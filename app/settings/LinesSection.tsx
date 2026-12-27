'use client';

import { galleryBlock, gallerySchedule, subscribeGallery, lastGalleryChoice } from '@/lib/api/galleryScheduler';
import { modes } from '@/lib/routePlan';
import { useEffect, useState } from 'react';
import { MdRefresh } from '@/components/icons/common';
import { MdSpeed } from '@/components/icons/settings';
import Badge from '@/components/Badge';
import Button from '@/components/Button';
import Collapse from '@/components/Collapse';
import Select from '@/components/Select';
import SwapContent from '@/components/SwapContent';
import ToggleSwitch from '@/components/ToggleSwitch';
import { ICON } from '@/lib/icons';
import { MEDIA_METHOD_LABELS, MEDIA_METHODS } from '@/lib/mediaControl';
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
import {
  currentLineLabels,
  forcedMediaMethod,
  isMediaForced,
  refreshRoutePolicy,
  subscribeRouteState,
} from '@/lib/route';
import { useMediaAcceleration, useMediaMethod } from '@/lib/mediaSizeContext';
import { changeSyncedSetting, useSyncedSetting } from '@/lib/settingsSync';
import MediaSpeedTest from './MediaSpeedTest';
import { ROW_CLASS, SettingsRow, SettingsSection, SwitchRow } from './SettingsRow';

const MEDIA_METHOD_OPTIONS = MEDIA_METHODS.map((value) => ({ value, label: MEDIA_METHOD_LABELS[value] }));

const GALLERY_SIZE_OPTIONS: { value: GalleryImageSize; label: string }[] = [
  { value: 'small', label: '流畅（320px）' },
  { value: 'medium', label: '标准（800px）' },
];

const GALLERY_SIZE_DESCRIPTIONS: Record<GalleryImageSize, string> = {
  small: '优先加载小图，更省流量',
  medium: '按屏幕大小优化清晰度',
};

const IMAGE_SIZE_OPTIONS: { value: DetailImageSize; label: string }[] = [
  { value: 'medium', label: '标准（800px）' },
  { value: 'large', label: '高清（1280px）' },
];

const DETAIL_SIZE_DESCRIPTIONS: Record<DetailImageSize, string> = {
  medium: '加载更快，点开仍可查看原图',
  large: '细节更清晰，点开可查看原图',
};

const SLIDESHOW_SIZE_DESCRIPTIONS: Record<SlideshowImageSize, string> = {
  medium: '放映时节省流量',
  large: '放映时保留更多细节',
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
  medium: '缓冲更快，更省流量',
  large: '兼顾画质与流畅度',
  full: '保留原始画质，缓冲时间较长',
};

/* What the server renders: `resolveApiLine` answers `direct` there and no policy is ever loaded,
   so `ready` is what keeps the row from claiming a line before the client has read one. */
const INITIAL = {
  ready: false,
  api: '直连',
  apiForced: false,
  mediaForced: false,
  pinned: null as MediaMethod | null,
};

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
function GalleryStatus() {
  const [info, setInfo] = useState('');
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      clearTimeout(timer);
      const h = galleryBlock();
      const left = Math.ceil((h.until - Date.now()) / 1000);
      const p = gallerySchedule()?.plan;
      setInfo(
        left > 0
          ? '图库请求已暂停 · ' + h.reason + ' · 剩余 ' + left + ' 秒'
          : p && p.mode !== 'legacy' && !p.shadow
            ? '公开图库：' +
              modes[p.mode] +
              (lastGalleryChoice() ? ' · ' + lastGalleryChoice() : '') +
              '（下方为基础线路）'
            : '',
      );
      if (left > 0) timer = setTimeout(update, 1000);
    };
    update();
    const unsubscribe = subscribeGallery(update);
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, []);
  return info ? <p className="text-body-m text-on-surface-variant">{info}</p> : null;
}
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
        pinned: forcedMediaMethod(),
      });
    };
    read();
    return subscribeRouteState(read);
  }, []);
  const [refreshing, setRefreshing] = useState(false);

  const relay = useSyncedSetting('useHongKongRelay');
  const accelerated = useMediaAcceleration();
  const method = useMediaMethod();
  const canChoose = accelerated && !lines.pinned;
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
      <GalleryStatus />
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
          description="通过 PicPony 获取图库数据，关闭后直连原站"
          checked={relay}
          onChange={(on) => changeSyncedSetting('useHongKongRelay', on)}
        />
      )}
      <div className={ROW_CLASS}>
        <div className="min-w-0 flex-1">
          <SwapContent contentKey={lines.mediaForced ? (lines.pinned ?? 'forced') : 'local'}>
            {lines.mediaForced ? (
              <div className="flex min-h-10 items-center justify-between gap-4">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                  <span className="text-label-l text-on-surface">媒体加速</span>
                  <Badge tone="primary">{lines.pinned ? '全站指定' : '全站开启'}</Badge>
                </div>
                {lines.pinned && (
                  <output aria-label="媒体加速方式" className="text-label-l text-on-surface">
                    {MEDIA_METHOD_LABELS[lines.pinned]}
                  </output>
                )}
              </div>
            ) : (
              <ToggleSwitch
                layout="row"
                label="媒体加速"
                description="加速大图、高清视频和原图下载"
                checked={accelerated}
                onChange={changeMediaAcceleration}
              />
            )}
          </SwapContent>
          <Collapse open={canChoose}>
            <div className="flex flex-wrap items-center justify-between gap-3 pt-4">
              <span className="text-label-l text-on-surface">媒体加速方式</span>
              <Select
                size="sm"
                className="ml-auto"
                value={method}
                disabled={!canChoose}
                onChange={changeMediaMethod}
                aria-label="媒体加速方式"
                options={MEDIA_METHOD_OPTIONS}
              />
            </div>
          </Collapse>
        </div>
      </div>
      <MediaSpeedTest accelerated={accelerated} method={method} />
      <SwitchRow
        label="并行加载"
        description="分段加载大原图，加快查看和保存"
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
            ? `跟随图片：${DETAIL_IMAGE_SHORT_LABELS[detailSize]}`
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

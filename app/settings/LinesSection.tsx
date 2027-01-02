'use client';

import { useEffect, useState } from 'react';
import { MdRefresh } from '@/components/icons/common';
import { MdSpeed, MdTroubleshoot } from '@/components/icons/settings';
import Badge from '@/components/Badge';
import Button from '@/components/Button';
import ButtonLink from '@/components/ButtonLink';
import Collapse from '@/components/Collapse';
import Select, { type SelectOption } from '@/components/Select';
import SwapContent from '@/components/SwapContent';
import ToggleSwitch from '@/components/ToggleSwitch';
import { galleryBlock, gallerySchedule, lastGalleryChoice, subscribeGallery } from '@/lib/api/galleryScheduler';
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
import { modes } from '@/lib/routePlan';
import { useMediaAcceleration, useMediaMethod } from '@/lib/mediaSizeContext';
import { API_RELAY_SETTING, changeSyncedSetting, useSyncedSetting } from '@/lib/settingsSync';
import MediaSpeedTest from './MediaSpeedTest';
import { SettingsDetails, SettingsPair } from './SettingsGroup';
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
  medium: '加载更快，仍可查看原图',
  large: '更清晰，仍可查看原图',
};

const SLIDESHOW_SIZE_DESCRIPTIONS: Record<SlideshowImageSize, string> = {
  medium: '放映时节省流量',
  large: '放映时保留更多细节',
};

const SIZE_LABELS: Record<GalleryImageSize | DetailImageSize | DetailVideoSize | SlideshowImageSize, string> = {
  small: '320px',
  medium: '800px',
  large: '1280px',
  full: '原画',
  follow: '跟随图片',
};

const DETAIL_VIDEO_SIZE_OPTIONS: SelectOption<DetailVideoSize>[] = [
  { value: 'follow', label: '跟随图片规格' },
  { value: 'medium', label: '标准（800px）' },
  { value: 'large', label: '高清（1280px）' },
  { value: 'full', label: '原画', supporting: '原始分辨率' },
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

/** A protection hold applies to both the base line and scheduled reads, including across tabs. */
function GalleryStatus() {
  const [info, setInfo] = useState('');
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      clearTimeout(timer);
      const h = galleryBlock();
      const left = Math.ceil((h.until - Date.now()) / 1000);
      const p = gallerySchedule()?.plan;
      const choice = lastGalleryChoice();
      setInfo(
        left > 0
          ? `图库请求已暂停 · ${h.reason} · 剩余 ${left} 秒`
          : p && p.mode !== 'legacy'
            ? `公开图库：${modes[p.mode]}${p.shadow ? '（影子模式，仍使用基础线路）' : ''}${choice ? ` · ${choice}` : ''}`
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
  return info ? <p className="mb-3 text-body-m text-on-surface-variant wrap-anywhere">{info}</p> : null;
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

  const apiRelayEnabled = useSyncedSetting(API_RELAY_SETTING);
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

  return (
    <>
      <SettingsSection
        title="加载与画质"
        icon={<MdSpeed size={ICON.control} />}
        status={<GalleryStatus />}
        actions={
          <Button size="xs" variant="tonal" icon={<MdRefresh />} loading={refreshing} onClick={refresh}>
            重新检测
          </Button>
        }
      >
        {lines.apiForced ? (
          <SettingsRow
            label="基础线路"
            badge={
              <Badge tone="warning" size="sm">
                全站强制
              </Badge>
            }
            supporting={`API：${lines.api}，已由管理员统一指定`}
          />
        ) : (
          <SwitchRow
            label="启用 PicPony API"
            description={
              lines.ready
                ? `基础线路：${lines.api}。${apiRelayEnabled ? '关闭后改为直连 Derpibooru' : '开启后改用 PicPony 中转'}`
                : '正在检测线路…'
            }
            checked={apiRelayEnabled}
            onChange={(on) => changeSyncedSetting(API_RELAY_SETTING, on)}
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
        <SwitchRow
          label="并行加载"
          description="查看大图、动图或下载原文件时最多用三路，开启媒体加速后其中一路使用所选线路"
          checked={parallel}
          onChange={changeParallelMedia}
        />
        <SettingsDetails
          label="图片与视频画质"
          summary={
            <span className="grid grid-cols-2 gap-x-4 tabular-nums @md/page:flex @md/page:flex-wrap">
              <span>瀑布流 {SIZE_LABELS[gallerySize]}</span>
              <span>详情 {SIZE_LABELS[detailSize]}</span>
              <span>视频 {SIZE_LABELS[detailVideoSize]}</span>
              <span>幻灯片 {SIZE_LABELS[slideshowSize]}</span>
            </span>
          }
        >
          <SettingsPair>
            <SettingsRow
              label="瀑布流图片大小"
              wrap="2xs"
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
              wrap="2xs"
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
          </SettingsPair>
          <SettingsPair>
            <SettingsRow
              label="详情页视频大小"
              wrap="2xs"
              supporting={
                detailVideoSize === 'follow'
                  ? `跟随图片：${SIZE_LABELS[detailSize]}`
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
              wrap="2xs"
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
          </SettingsPair>
        </SettingsDetails>
      </SettingsSection>

      <SettingsSection title="诊断" icon={<MdTroubleshoot size={ICON.control} />}>
        <MediaSpeedTest accelerated={accelerated} method={method} />
        <SettingsRow
          label="性能测试"
          supporting="检测交互与滚动流畅度，并生成测试报告"
          action={
            <ButtonLink href="/perf" aria-label="打开性能测试" variant="tonal">
              打开
            </ButtonLink>
          }
        />
      </SettingsSection>
    </>
  );
}

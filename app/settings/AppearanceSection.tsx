'use client';

import { useId, useRef, useState } from 'react';
import { MdPalette } from '@/components/icons/common';
import { TuneGlyph } from '@/components/icons/adjustGlyphs';
import { MdBrightness6, MdOutlineViewSidebar } from '@/components/icons/settings';
import CheckGlyph from '@/components/CheckGlyph';
import Select from '@/components/Select';
import ToggleSwitch from '@/components/ToggleSwitch';
import PaletteSwatches from '@/components/PaletteSwatches';
import { changeScheme } from '@/lib/motionLazy';
import { ICON } from '@/lib/icons';
import { changeSyncedSetting, useSyncedSetting, type DetailLayout } from '@/lib/settingsSync';
import { cn } from '@/lib/utils';
import {
  SKY_PALETTE,
  commitMotion,
  useMotionSetting,
  useMotionSpeed,
  useMotionTier,
  useMotionMode,
  useMotionEnabled,
  usePalette,
  useScheme,
  useSchemeSetting,
  useSkyPhase,
  type ColorScheme,
  type EntranceMode,
  type MotionSetting,
  type MotionSpeed,
} from '@/lib/appearance';
import { skyPhaseEntry } from '@/lib/skyPalette';
import { ROW_STACK_CLASS, RowButton, SettingsRow, SettingsSection, SwitchRow } from './SettingsRow';
import { MOTION_PRESETS, MOTION_EFFECTS } from '@/lib/motionPreferences';
import { MotionSpeedDialog, MotionEffectsDialog } from './MotionPreferencesDialog';

/** What each 入场动画 does, under the row. */
const ENTRANCE_DESCRIPTIONS: Record<EntranceMode, string> = {
  blocking: '完整播放开屏动画后再显示页面',
  'non-blocking': '页面就绪后即结束开屏动画',
  off: '不播放入场动画',
};

/**
 * 主题配色 — one self-contained block around `PaletteSwatches`, the colour system's own section:
 * the eleven palettes, 配色方案 (多色 / 单色) and the custom colour. **It follows the account**
 * (the original front end's `theme`, and this app's `themeHues` and custom 副色相 beside it —
 * `lib/settingsSync.ts`, which sees a change through `lib/appearance`'s subscription). The block's
 * contents belong to the colour system.
 */
export function PaletteSection({ signedIn }: { signedIn: boolean }) {
  return (
    <SettingsSection
      title="主题配色"
      icon={<MdPalette size={ICON.control} />}
      subtitle={signedIn ? '随账号同步到你登录的设备' : undefined}
    >
      <div className={ROW_STACK_CLASS} data-palette-block="">
        <PaletteSwatches className="w-full" />
      </div>
    </SettingsSection>
  );
}

const DETAIL_LAYOUT_OPTIONS: readonly {
  value: DetailLayout;
  label: string;
  description: string;
}[] = [
  {
    value: 'stacked',
    label: '上下布局',
    description: '图片居中展示，向下滚动浏览信息与评论',
  },
  {
    value: 'split',
    label: '左右分栏',
    description: '宽屏左侧固定图片、右侧滚动，窄屏自动切回',
  },
];

/** Minimal scenic artwork glyph inside a layout preview's media canvas, painted in `primary-ink`
 * on `primary-container` so it reads clearly as a picture across light, dark and every theme. */
function MiniatureArtwork() {
  return (
    <svg
      viewBox="0 0 36 24"
      className="h-6 w-9 text-primary-ink forced-colors:text-[color:CanvasText]"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="9.5" cy="7.5" r="2.5" fill="currentColor" />
      <path
        d="M3.5 20.2 11.4 12.6a1.4 1.4 0 0 1 2 0l3 3 5.4-6.4a1.4 1.4 0 0 1 2.1 0l8.6 11A1.4 1.4 0 0 1 31.4 22.5H4.6a1.4 1.4 0 0 1-1.1-2.3Z"
        fill="currentColor"
      />
    </svg>
  );
}

/** Schematic vote-meter miniature — deliberately neutral so severity fills do not crowd the layout preview. */
function MiniatureVotes({ className }: { className?: string }) {
  return (
    <div className={cn('flex items-center gap-1', className)}>
      <span className="size-1.5 shrink-0 rounded-full bg-surface-container-highest forced-boundary" />
      <span className="flex h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-surface-container-high forced-boundary">
        <span className="h-full w-4/5 rounded-full bg-outline-variant forced-mark" />
      </span>
      <span className="size-1.5 shrink-0 rounded-full bg-surface-container-highest forced-boundary" />
    </div>
  );
}

/** Miniature replica of `TagList` chips — scaled 1:4 from real 32dp chips with 8dp corners
 * (`8px` tall, `rx="2"`), so tags stay visibly shorter than the `10px` pill action buttons above
 * while reading cleanly as rounded rectangles rather than pills. */
function MiniatureTags({ widths }: { widths: readonly number[] }) {
  const gap = 4;
  const totalWidth = widths.reduce((sum, width, index) => sum + width + (index > 0 ? gap : 0), 0);
  const rects = widths.reduce<{ x: number; w: number }[]>((acc, w) => {
    const prev = acc[acc.length - 1];
    acc.push({ x: prev ? prev.x + prev.w + gap : 0, w });
    return acc;
  }, []);
  return (
    <svg
      viewBox={`0 0 ${totalWidth} 8`}
      width={totalWidth}
      height={8}
      className="block h-2 max-w-full shrink-0 text-surface-container-highest"
      fill="none"
      aria-hidden="true"
    >
      {rects.map(({ x, w }) => (
        <rect
          key={x}
          x={x + 0.5}
          y={0.5}
          width={w - 1}
          height={7}
          rx={2}
          fill="currentColor"
          className="forced-colors:fill-none forced-colors:stroke-[color:CanvasText]"
        />
      ))}
    </svg>
  );
}

/** Miniature replica of one comment row — an avatar and two text lines. */
function MiniatureComment({ tone }: { tone: 'primary' | 'secondary' }) {
  return (
    <div className="forced-boundary flex h-full items-center gap-1.5 rounded-xs bg-surface-container px-1.5">
      <span
        className={cn(
          'forced-boundary size-2.5 shrink-0 rounded-full',
          tone === 'primary' ? 'bg-primary-container' : 'bg-secondary-container',
        )}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="forced-mark h-1 w-2/3 rounded-full bg-outline-variant" />
        <span className="h-1 w-2/5 rounded-full bg-surface-container-highest" />
      </div>
    </div>
  );
}

/** Where each block of the layout preview sits, as percentages of the panel. Both layouts draw the
 *  same blocks, so switching the layout moves them on `defaultSpatial` instead of swapping two
 *  pictures: the artwork leaves the centred column for the left pane, the header, actions, tags
 *  and comments travel to the right pane, and the column rule and the second comment arrive. */
type PreviewRect = { left: string; top: string; width: string; height: string; opacity?: number };

const PREVIEW_RECTS: Record<DetailLayout, Record<string, PreviewRect>> = {
  stacked: {
    avatar: { left: '2.5%', top: '6%', width: '8px', height: '8px' },
    dots: { left: 'calc(100% - 2.5% - 20px)', top: '6%', width: '20px', height: '8px' },
    titleA: { left: '22%', top: '6%', width: '20%', height: '6px' },
    titleB: { left: '58%', top: '6%', width: '20%', height: '6px' },
    artwork: { left: '22%', top: '14%', width: '56%', height: '36%' },
    actions: { left: '22%', top: '54%', width: '56%', height: '10px' },
    tags: { left: '22%', top: '65%', width: '30%', height: '8px' },
    rule: { left: '22%', top: '73%', width: '56%', height: '1px' },
    commentA: { left: '22%', top: '78%', width: '56%', height: '15%' },
    commentB: { left: '22%', top: '78%', width: '56%', height: '15%', opacity: 0 },
    divider: { left: '60%', top: '0%', width: '1px', height: '100%', opacity: 0 },
    scrollbar: { left: 'calc(100% - 6px)', top: '20%', width: '2px', height: '24%' },
  },
  split: {
    avatar: { left: '2.5%', top: '6%', width: '8px', height: '8px' },
    dots: { left: 'calc(100% - 2.5% - 20px)', top: '6%', width: '20px', height: '8px' },
    titleA: { left: '63.5%', top: '7%', width: 'calc(34% - 28px)', height: '6px' },
    titleB: { left: '63.5%', top: '15%', width: '16%', height: '4px' },
    artwork: { left: '4%', top: '20%', width: '52%', height: '48%' },
    actions: { left: '63.5%', top: '26%', width: '32%', height: '10px' },
    tags: { left: '63.5%', top: '38%', width: '24%', height: '8px' },
    rule: { left: '63.5%', top: '47%', width: '32%', height: '1px' },
    commentA: { left: '63.5%', top: '52%', width: '32%', height: '14%' },
    commentB: { left: '63.5%', top: '70%', width: '32%', height: '14%' },
    divider: { left: '60%', top: '0%', width: '1px', height: '100%' },
    scrollbar: { left: 'calc(100% - 6px)', top: '22%', width: '2px', height: '24%' },
  },
};

/** Travel on `defaultSpatial`, presence on `defaultEffects`: the pair every layout change uses. */
const PREVIEW_TRANSITION = [
  'left var(--duration-spring-default-spatial) var(--ease-spring-default-spatial)',
  'top var(--duration-spring-default-spatial) var(--ease-spring-default-spatial)',
  'width var(--duration-spring-default-spatial) var(--ease-spring-default-spatial)',
  'height var(--duration-spring-default-spatial) var(--ease-spring-default-spatial)',
  'opacity var(--duration-spring-default-effects) var(--ease-spring-effects)',
].join(', ');

function PreviewBlock({
  rect,
  className,
  children,
}: {
  rect: PreviewRect;
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <div
      className={cn('absolute', className)}
      style={{ ...rect, opacity: rect.opacity ?? 1, transition: PREVIEW_TRANSITION }}
    >
      {children}
    </div>
  );
}

/** Schematic preview of the image-detail layout, drawn strictly from surface/container tokens.
 * Mirrors the real `PicDetail` anatomy at ~1:4 scale (header, artwork, primary actions, quiet vote
 * meter, rounded-rectangle tags and comment rows). One thumbnail serves both layouts: the blocks
 * travel to the other layout's rects when the choice changes. */
function DetailLayoutPreview({ layout, className }: { layout: DetailLayout; className?: string }) {
  const rect = PREVIEW_RECTS[layout];
  return (
    <div
      aria-hidden="true"
      className={cn(
        'forced-boundary forced-colors:text-[color:CanvasText] relative h-52 w-full overflow-hidden rounded-md bg-surface-container-lowest',
        className,
      )}
    >
      <PreviewBlock rect={rect.avatar} className="forced-boundary rounded-full bg-surface-container-highest" />
      <PreviewBlock rect={rect.dots} className="flex gap-1">
        <span className="forced-boundary size-2 rounded-full bg-surface-container-highest" />
        <span className="forced-boundary size-2 rounded-full bg-surface-container-highest" />
      </PreviewBlock>
      <PreviewBlock rect={rect.titleA} className="forced-boundary rounded-full bg-surface-container-highest" />
      <PreviewBlock rect={rect.titleB} className="forced-boundary rounded-full bg-surface-container-highest" />
      <PreviewBlock
        rect={rect.artwork}
        className="forced-boundary flex items-center justify-center rounded-xs bg-primary-container"
      >
        <MiniatureArtwork />
      </PreviewBlock>
      <PreviewBlock rect={rect.actions} className="flex items-center gap-1.5">
        <span className="forced-mark h-2.5 w-1/6 shrink-0 rounded-full bg-primary" />
        <span className="forced-boundary h-2.5 w-1/7 shrink-0 rounded-full bg-secondary-container" />
        <MiniatureVotes className="min-w-0 flex-1" />
        <span className="forced-boundary h-2.5 w-1/4 shrink-0 rounded-full bg-surface-container-highest" />
      </PreviewBlock>
      <PreviewBlock rect={rect.tags}>
        <MiniatureTags widths={[20, 30, 24]} />
      </PreviewBlock>
      <PreviewBlock rect={rect.rule} className="bg-outline-variant" />
      <PreviewBlock rect={rect.commentA}>
        <MiniatureComment tone="primary" />
      </PreviewBlock>
      <PreviewBlock rect={rect.commentB}>
        <MiniatureComment tone="secondary" />
      </PreviewBlock>
      <PreviewBlock rect={rect.divider} className="bg-outline-variant" />
      <PreviewBlock rect={rect.scrollbar} className="forced-mark rounded-full bg-outline-variant" />
    </div>
  );
}

/**
 * 图片详情页样式 — one shared layout preview beside a visual radio-card selector, matching
 * `PaletteSection`'s tone-separated selection style and roving-tabindex radiogroup keyboard
 * navigation. The preview is a single thumbnail: choosing a layout moves its blocks to the other
 * layout's rects rather than swapping one picture for another. The section's own arrangement
 * follows its width: the preview sits above the choices on a narrow screen and beside them on a
 * wide one.
 */
export function DetailLayoutSection({ signedIn }: { signedIn: boolean }) {
  const layout = useSyncedSetting('detailLayout');
  const mobilePullDismiss = useSyncedSetting('detailMobilePullDismiss');
  const mobileSwipeStep = useSyncedSetting('detailMobileSwipeStep');
  const mobileStepButtons = useSyncedSetting('detailMobileStepButtons');
  const idPrefix = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  const onKeyDown = (event: React.KeyboardEvent, index: number) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    let next: number | null = null;
    if (step !== undefined) next = (index + step + DETAIL_LAYOUT_OPTIONS.length) % DETAIL_LAYOUT_OPTIONS.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = DETAIL_LAYOUT_OPTIONS.length - 1;
    if (next === null) return;
    event.preventDefault();
    refs.current[next]?.focus();
    changeSyncedSetting('detailLayout', DETAIL_LAYOUT_OPTIONS[next]!.value);
  };

  return (
    <SettingsSection
      title="图片详情页"
      icon={<MdOutlineViewSidebar size={ICON.control} />}
      subtitle={signedIn ? '随账号同步到你登录的设备' : undefined}
    >
      <div className={ROW_STACK_CLASS}>
        <div className="@container w-full">
          <div className="flex flex-col gap-3 @xl:flex-row @xl:items-start">
            <DetailLayoutPreview layout={layout} className="@xl:w-1/2" />
            <div
              role="radiogroup"
              aria-label="图片详情页样式"
              className="grid flex-1 grid-cols-1 gap-3 @md:grid-cols-2 @xl:grid-cols-1"
            >
              {DETAIL_LAYOUT_OPTIONS.map((option, index) => {
                const selected = option.value === layout;
                const titleId = `${idPrefix}-${option.value}-title`;
                const descId = `${idPrefix}-${option.value}-desc`;
                return (
                  <button
                    key={option.value}
                    ref={(node) => {
                      refs.current[index] = node;
                    }}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    aria-labelledby={titleId}
                    aria-describedby={descId}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => changeSyncedSetting('detailLayout', option.value)}
                    onKeyDown={(event) => onKeyDown(event, index)}
                    data-ripple
                    className={cn(
                      'state-layer focus-ring ripple-secondary flex min-w-0 cursor-pointer flex-col items-stretch rounded-md p-3 text-left transition-ui select-none touch-manipulation focus-visible:outline-hidden focus-visible:ring-2',
                      selected
                        ? 'forced-selected bg-secondary-container text-on-secondary-container'
                        : 'forced-boundary bg-surface-container-high text-on-surface',
                    )}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <p id={titleId} className={selected ? 'text-label-l-emphasized' : 'text-label-l'}>
                          {option.label}
                        </p>
                        <p id={descId} className={cn('text-body-s', !selected && 'text-on-surface-variant')}>
                          {option.description}
                        </p>
                      </div>
                      <span
                        aria-hidden="true"
                        className={cn(
                          'grid size-5 shrink-0 place-items-center rounded-full',
                          selected &&
                            'bg-primary-ink text-on-primary-ink forced-colors:bg-[color:HighlightText] forced-colors:text-[color:Highlight]',
                        )}
                      >
                        {selected && <CheckGlyph className="size-3.5" />}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
      <SwitchRow
        label="下拉关闭"
        description="触控时在详情页顶部向下拖动以返回图片列表"
        checked={mobilePullDismiss}
        onChange={(on) => changeSyncedSetting('detailMobilePullDismiss', on)}
      />
      <SwitchRow
        label="左右滑动切换"
        description="触控时在图片上左右滑动以切换上一张或下一张"
        checked={mobileSwipeStep}
        onChange={(on) => changeSyncedSetting('detailMobileSwipeStep', on)}
      />
      <SwitchRow
        label="左右切换按钮"
        description="在窄屏详情页顶部显示上一张与下一张按钮，关闭后内容将上移"
        checked={mobileStepButtons}
        onChange={(on) => changeSyncedSetting('detailMobileStepButtons', on)}
      />
    </SettingsSection>
  );
}

/**
 * 模式与动画 — the four preferences that describe the screen rather than the person, so they stay
 * on this device: a phone in a dark room and a desktop in daylight are different screens. Owned
 * by `lib/appearance`, which keeps the stored keys, the cookie, the `<html>` attribute and the
 * subscription in one place. 入场动画 also follows the account through the synced registry;
 * its local value and first-paint cookie remain the same.
 *
 * **跟随系统 is a switch of its own, and 主题模式 only ever says 月之亮面 or 月之暗面** (decision 20). The
 * stored model was always two answers — follow the system or not, and which scheme when not — and
 * one three-way list hid the second behind the first. While the switch is on, the mode is disabled
 * rather than hidden and shows the scheme the system resolves to right now; turning the switch off
 * keeps that scheme, so nothing on screen changes. The app bar's button writes an explicit scheme,
 * which turns the switch off — the same model.
 */
export function ModeAndMotionSection() {
  const palette = usePalette();
  const skyLocked = palette === SKY_PALETTE;
  const skyPhase = useSkyPhase();
  const schemeSetting = useSchemeSetting();
  /* The scheme in force (the root class), which is what the disabled mode displays. */
  const scheme = useScheme();
  const followsSystem = schemeSetting === 'system';
  const motionSetting = useMotionSetting();
  const motionSpeed = useMotionSpeed();
  const motionMode = useMotionMode();
  const entranceTier = useMotionTier('entrance');
  const entrances = useSyncedSetting('introAnimation');
  const [speedDialogOpen, setSpeedDialogOpen] = useState(false);
  const [effectsDialogOpen, setEffectsDialogOpen] = useState(false);

  /* Speed applies to every tier that has a length: the tier decides the form, the speed decides
     the clock. Disabled rather than hidden when 动画效果 is off — a control that vanishes is a
     control the user has to rediscover. */
  const speedAvailable = useMotionEnabled();
  const skySchemeNotice = skyLocked
    ? `当前使用天空配色（${skyPhaseEntry(skyPhase).label}），深浅模式随时间自动切换`
    : undefined;

  return (
    <SettingsSection title="模式与动画" icon={<MdBrightness6 size={ICON.control} />} subtitle="仅保存在本设备">
      {/* One block: 跟随系统 controls whether 主题模式 is active, so it leads the mode selector
          above an inner rule. Both lock while 天空 owns the colour scheme. */}
      <div className={ROW_STACK_CLASS}>
        <ToggleSwitch
          layout="row"
          checked={followsSystem}
          disabled={skyLocked}
          onChange={(on) => changeScheme(on ? 'system' : scheme)}
          label="跟随系统"
          description={skySchemeNotice}
        />
        <div className="border-outline-variant flex items-center gap-4 border-t pt-4">
          <p className="text-label-l text-on-surface min-w-0 flex-1">主题模式</p>
          <Select
            size="sm"
            value={scheme}
            onChange={(v) => changeScheme(v as ColorScheme)}
            disabled={followsSystem || skyLocked}
            aria-label="主题模式"
            options={[
              { value: 'light', label: '月之亮面' },
              { value: 'dark', label: '月之暗面' },
            ]}
          />
        </div>
      </div>

      <SettingsRow
        label="动画效果"
        supporting={
          motionSetting === 'system' ? (motionMode === 'reduced' ? '当前为减弱动画' : '当前为标准动画') : undefined
        }
        wrap={motionMode === 'custom' ? 'sm' : undefined}
        action={
          <>
            {motionMode === 'custom' && (
              <RowButton label="配置动画效果" icon={<TuneGlyph />} onClick={() => setEffectsDialogOpen(true)}>
                配置
              </RowButton>
            )}
            <Select
              size="sm"
              value={motionSetting}
              onChange={(v) => commitMotion(v as MotionSetting, motionSpeed)}
              aria-label="动画效果"
              options={[
                { value: 'system', label: '跟随系统' },
                ...MOTION_EFFECTS.map((option) => ({ ...option, label: `${option.label}动画` })),
                { value: 'custom', label: '自定义' },
              ]}
            />
          </>
        }
      />
      <SettingsRow
        label="动画速度"
        wrap={motionSpeed === 'custom' ? 'sm' : undefined}
        action={
          <>
            {motionSpeed === 'custom' && (
              <RowButton
                label="配置动画速度"
                icon={<TuneGlyph />}
                disabled={!speedAvailable}
                onClick={() => setSpeedDialogOpen(true)}
              >
                配置
              </RowButton>
            )}
            <Select
              size="sm"
              value={motionSpeed}
              disabled={!speedAvailable}
              onChange={(v) => commitMotion(motionSetting, v as MotionSpeed)}
              aria-label="动画速度"
              options={[...MOTION_PRESETS, { value: 'custom', label: '自定义' }]}
            />
          </>
        }
      />
      {/* The one row here that follows the account (the original front end's `introAnimationEnabled`,
          and `introAnimationBlocking` beside it): under a section headed 仅保存在本设备 it says so
          itself (review P5-F7). Three ways rather than a switch: 阻塞 and 不阻塞 both play the
          full-screen splash — the first leaves once the mark has landed, the second (the default)
          as soon as the page has loaded — and 关闭 turns every entrance off. */}
      <SettingsRow
        label="入场动画"
        supporting={
          <>
            <span className="block">{ENTRANCE_DESCRIPTIONS[entrances]}</span>
            <span className="block">此项随账号同步到你登录的设备</span>
          </>
        }
        action={
          <Select
            size="sm"
            value={entrances}
            disabled={entranceTier === 'off'}
            onChange={(value) => changeSyncedSetting('introAnimation', value)}
            aria-label="入场动画"
            options={[
              { value: 'blocking', label: '完整播放' },
              { value: 'non-blocking', label: '快速进入' },
              { value: 'off', label: '关闭' },
            ]}
          />
        }
      />
      <MotionSpeedDialog isOpen={speedDialogOpen} onClose={() => setSpeedDialogOpen(false)} />
      <MotionEffectsDialog isOpen={effectsDialogOpen} onClose={() => setEffectsDialogOpen(false)} />
    </SettingsSection>
  );
}

'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, type ReactNode, type Ref } from 'react';
import Button from '@/components/Button';
import { buttonClasses } from '@/components/buttonStyles';
import IconButton, { iconButtonClasses } from '@/components/IconButton';
import { useTooltip } from '@/components/Tooltip';
import { DownloadGlyph, type DownloadGlyphHandle } from '@/components/icons/DownloadGlyph';
import { LibraryAddGlyph, LibraryAddIcon, ShareGlyph, ShareIcon } from '@/components/icons/actionGlyphs';
import { pathIcon, SvgIcon } from '@/components/icons/SvgIcon';
import { getImageHeroRuntime, subscribeImageHeroRuntime } from '@/lib/hero/runtime';
import { cn } from '@/lib/utils';

const DERPI_LABEL = '在 Derpibooru 查看';
/** Tailwind `@3xl` (`48rem`) threshold above which `--detail-primary-w` sizes the secondary capsule. */
const WIDE_CONTAINER_MIN_PX = 768;
/** Matches the CSS `14.125rem` (`226px` at 16px root) fallback on the secondary capsule. */
const FALLBACK_PRIMARY_W_PX = 226;

const StarGlyph = /*#__PURE__*/ pathIcon(
  'M12 17.27 18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z',
);
const StarBorderGlyph = /*#__PURE__*/ pathIcon(
  'm22 9.24-7.19-.62L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21 12 17.27 18.18 21l-1.63-7.03zM12 15.4l-3.76 2.27 1-4.28-3.32-2.88 4.38-.38L12 6.1l1.71 4.04 4.38.38-3.32 2.88 1 4.28z',
);
const TranslateGlyph = /*#__PURE__*/ pathIcon(
  'm12.87 15.07-2.54-2.51.03-.03A17.5 17.5 0 0 0 14.07 6H17V4h-7V2H8v2H1v1.99h11.17C11.5 7.92 10.44 9.75 9 11.35 8.07 10.32 7.3 9.19 6.69 8h-2c.73 1.63 1.73 3.17 2.98 4.56l-5.09 5.02L4 19l5-5 3.11 3.11zM18.5 10h-2L12 22h2l1.12-3h4.75L21 22h2zm-2.62 7 1.62-4.33L19.12 17z',
);
const OpenInNewGlyph = /*#__PURE__*/ pathIcon(
  'M19 19H5V5h7V3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14c1.1 0 2-.9 2-2v-7h-2zM14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3z',
);
const FlagGlyph = /*#__PURE__*/ pathIcon('M14.4 6 14 4H5v17h2v-7h5.6l.4 2h7V6z');
const SlideshowGlyph = /*#__PURE__*/ pathIcon(
  'M4 6H2v14c0 1.1.9 2 2 2h14v-2H4zm16-4H8c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2m-8 12.5v-9l6 4.5z',
);

const PASSIVE_ACTION_ICON_CLASS = iconButtonClasses({ variant: 'standard', size: 'sm' });
const PASSIVE_FILLED_BTN_CLASS = buttonClasses({ variant: 'filled', className: 'w-full @3xl:w-auto' });
const PASSIVE_TONAL_BTN_CLASS = buttonClasses({ variant: 'tonal', className: 'w-full @3xl:w-auto' });
// Allow the score to yield room to six 48 dp touch targets at the wide breakpoint.
const ACTION_ROW_CLASS =
  'flex flex-col gap-3 @3xl:grid @3xl:grid-cols-[1fr_minmax(14rem,26rem)_1fr] @3xl:items-center @3xl:gap-x-4';
const SECONDARY_CAPSULE_CLASS =
  'flex h-10 w-full min-w-fit items-center justify-evenly self-center rounded-full bg-surface-container-highest px-1 pointer-coarse:gap-4 @3xl:col-start-3 @3xl:w-[var(--detail-primary-w,14.125rem)] @3xl:justify-between @3xl:justify-self-end';

/** Static rest silhouette matching `DownloadGlyph`, without `useId` / `useEffect` / `clipPath`. */
function DownloadIconCopy() {
  return (
    <SvgIcon>
      <path d="M19 9h-4V3H9v6H5l7 7zM5 20h14v-2H5z" />
    </SvgIcon>
  );
}

/**
 * Zero-hook inert copy for Hero Stage and loading skeletons: pixel-identical geometry to
 * `DetailActionsLive` without refs, effects, `useTooltip`, `ResizeObserver` or `react-icons`.
 */
function DetailActionsPassive({
  canTranslate,
  isVideo,
  center,
}: {
  canTranslate: boolean;
  isVideo: boolean;
  center?: ReactNode;
}) {
  return (
    <div data-image-detail-actions inert aria-hidden="true" className="@container w-full">
      <div className={ACTION_ROW_CLASS}>
        <div className="grid grid-cols-2 gap-2 @3xl:flex @3xl:items-center @3xl:justify-self-start">
          <span aria-hidden="true" className={PASSIVE_FILLED_BTN_CLASS}>
            <span aria-hidden="true" className="inline-flex shrink-0 items-center justify-center [&>svg]:block">
              <DownloadIconCopy />
            </span>
            <span className="min-w-0 truncate">{isVideo ? '下载视频' : '下载原图'}</span>
          </span>
          <span aria-hidden="true" className={PASSIVE_TONAL_BTN_CLASS}>
            <span aria-hidden="true" className="inline-flex shrink-0 items-center justify-center [&>svg]:block">
              <StarBorderGlyph />
            </span>
            <span className="min-w-0 truncate">
              <span className="grid place-items-center">
                <span aria-hidden="true" className="col-start-1 row-start-1 invisible">
                  已收藏
                </span>
                <span className="col-start-1 row-start-1">收藏</span>
              </span>
            </span>
          </span>
        </div>
        {center && (
          <div className="order-last flex w-full justify-center @3xl:order-none @3xl:justify-self-center">{center}</div>
        )}
        <div className={SECONDARY_CAPSULE_CLASS}>
          <span aria-hidden="true" className={PASSIVE_ACTION_ICON_CLASS}>
            <LibraryAddIcon />
          </span>
          <span aria-hidden="true" className={PASSIVE_ACTION_ICON_CLASS}>
            <ShareIcon />
          </span>
          <span aria-hidden="true" className={PASSIVE_ACTION_ICON_CLASS}>
            <SlideshowGlyph />
          </span>
          {canTranslate && (
            <span aria-hidden="true" className={PASSIVE_ACTION_ICON_CLASS}>
              <TranslateGlyph />
            </span>
          )}
          <span aria-hidden="true" className={PASSIVE_ACTION_ICON_CLASS}>
            <OpenInNewGlyph />
          </span>
          <span aria-hidden="true" className={PASSIVE_ACTION_ICON_CLASS}>
            <FlagGlyph />
          </span>
        </div>
      </div>
    </div>
  );
}

type SaveAction = (onSaved: () => void) => void;

/* The spinner unmounts the glyph. A successful press and its glyph can arrive in either
   order, especially when the favourites index publishes on the next paint. Consume the
   acknowledgement once, and discard it on a step even if we later return to this picture. */
function useConfirmedGlyph<T>(imageId: number | undefined, action: SaveAction | undefined, play: (glyph: T) => void) {
  const glyph = useRef<T>(null);
  const pending = useRef<{ saved: boolean } | null>(null);
  useLayoutEffect(
    () => () => {
      pending.current = null;
    },
    [imageId],
  );

  const attach = useCallback(
    (node: T | null) => {
      glyph.current = node;
      if (!node || !pending.current?.saved) return;
      pending.current = null;
      play(node);
    },
    [play],
  );

  const press = () => {
    const request = { saved: false };
    pending.current = request;
    action?.(() => {
      if (pending.current !== request) return;
      request.saved = true;
      attach(glyph.current);
    });
  };
  return { attach, press };
}

const strikeDownload = (glyph: DownloadGlyphHandle) => glyph.strike();
const fillStar = (glyph: SVGSVGElement) => glyph.classList.add('animate-reaction-fill');

interface DetailActionsProps {
  imageId?: number;
  passive?: boolean;
  isFaved?: boolean;
  faveBusy?: boolean;
  downloading?: boolean;
  /** A video saves its file too, but the control says so. */
  isVideo?: boolean;
  sharing?: boolean;
  pickerOpen?: boolean;
  shareOpen?: boolean;
  canTranslate?: boolean;
  translationShown?: boolean;
  translationBusy?: boolean;
  faveRef?: Ref<HTMLButtonElement>;
  shareRef?: Ref<HTMLButtonElement>;
  onDownload?: SaveAction;
  onFave?: SaveAction;
  onPickFolder?: () => void;
  onShare?: () => void;
  onSlideshow?: () => void;
  onTranslate?: () => void;
  onReport?: () => void;
  /** Compact read-only metadata centered between primary and secondary actions on wide rows. */
  center?: ReactNode;
  children?: ReactNode;
}

function DetailActionsLive({
  imageId,
  isFaved = false,
  faveBusy = false,
  downloading = false,
  isVideo = false,
  sharing = false,
  pickerOpen = false,
  shareOpen = false,
  canTranslate = true,
  translationShown = false,
  translationBusy = false,
  faveRef,
  shareRef,
  onDownload,
  onFave,
  onPickFolder,
  onShare,
  onSlideshow,
  onTranslate,
  onReport,
  center,
  children,
}: DetailActionsProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const primaryRef = useRef<HTMLDivElement>(null);
  const { attach: downloadRef, press: pressDownload } = useConfirmedGlyph(imageId, onDownload, strikeDownload);
  const { attach: starRef, press: pressFave } = useConfirmedGlyph(imageId, onFave, fillStar);
  const { anchorRef: derpiRef, anchorProps: derpiProps, tooltip: derpiTooltip } = useTooltip(DERPI_LABEL);

  /* Match the wide-row secondary capsule to the primary actions' total width (`@3xl`, >= 768px).
     Both favourite labels share one grid cell so toggling never shifts the row.
     Deferred until Hero leaves `opening.*` and skipped below 768px or within 1px of the
     `14.125rem` (`226px`) CSS fallback so setting inherited `--detail-primary-w` on `@container`
     never triggers a mid-flight `UpdateLayoutTree` storm on mobile or default-font desktop. */
  useEffect(() => {
    const root = rootRef.current;
    const primary = primaryRef.current;
    if (!root || !primary || typeof ResizeObserver === 'undefined') return;
    let observer: ResizeObserver | null = null;
    let unsubRuntime: (() => void) | null = null;
    let last = '';
    let rootWidth = 0;
    let primaryWidth = 0;

    const attach = () => {
      if (observer) return;
      observer = new ResizeObserver((entries) => {
        for (let i = 0; i < entries.length; i += 1) {
          const entry = entries[i]!;
          const box = Array.isArray(entry.borderBoxSize) ? entry.borderBoxSize[0] : entry.borderBoxSize;
          const inlineSize = box?.inlineSize ?? entry.contentRect.width;
          if (entry.target === root) rootWidth = inlineSize;
          else if (entry.target === primary) primaryWidth = inlineSize;
        }
        if (rootWidth < WIDE_CONTAINER_MIN_PX) {
          if (last !== '') {
            last = '';
            root.style.removeProperty('--detail-primary-w');
          }
          return;
        }
        const width = Math.round(primaryWidth);
        if (width <= 0) return;
        if (Math.abs(width - FALLBACK_PRIMARY_W_PX) <= 1) {
          if (last !== '') {
            last = '';
            root.style.removeProperty('--detail-primary-w');
          }
          return;
        }
        const next = `${width}px`;
        if (next === last) return;
        last = next;
        root.style.setProperty('--detail-primary-w', next);
      });
      observer.observe(root, { box: 'border-box' });
      observer.observe(primary, { box: 'border-box' });
    };

    const isOpening = () => getImageHeroRuntime().phase.startsWith('opening.');
    if (isOpening()) {
      unsubRuntime = subscribeImageHeroRuntime(() => {
        if (isOpening()) return;
        unsubRuntime?.();
        unsubRuntime = null;
        attach();
      });
    } else {
      attach();
    }

    return () => {
      unsubRuntime?.();
      unsubRuntime = null;
      observer?.disconnect();
      observer = null;
    };
  }, []);

  const faveLabel = (
    <span className="grid place-items-center">
      <span aria-hidden={!isFaved || undefined} className={cn('col-start-1 row-start-1', !isFaved && 'invisible')}>
        已收藏
      </span>
      <span aria-hidden={isFaved || undefined} className={cn('col-start-1 row-start-1', isFaved && 'invisible')}>
        收藏
      </span>
    </span>
  );

  return (
    <div ref={rootRef} data-image-detail-actions className="@container w-full">
      <div className={ACTION_ROW_CLASS}>
        <div ref={primaryRef} className="grid grid-cols-2 gap-2 @3xl:flex @3xl:items-center @3xl:justify-self-start">
          <Button
            variant="filled"
            icon={<DownloadGlyph key={imageId} ref={downloadRef} />}
            loading={downloading}
            onClick={pressDownload}
            className="w-full @3xl:w-auto"
          >
            {isVideo ? '下载视频' : '下载原图'}
          </Button>
          <Button
            ref={faveRef}
            variant={isFaved ? 'tertiary' : 'tonal'}
            aria-label="收藏"
            aria-pressed={isFaved}
            loading={faveBusy}
            className={cn('w-full @3xl:w-auto', isFaved && 'rounded-md data-pressed:rounded-sm forced-selected')}
            icon={isFaved ? <StarGlyph key={imageId} ref={starRef} /> : <StarBorderGlyph />}
            onClick={pressFave}
          >
            {faveLabel}
          </Button>
        </div>
        {center && (
          <div className="order-last flex w-full justify-center @3xl:order-none @3xl:justify-self-center">{center}</div>
        )}
        <div className={SECONDARY_CAPSULE_CLASS}>
          <IconButton
            size="sm"
            aria-label="收藏到…"
            aria-haspopup="dialog"
            aria-expanded={pickerOpen}
            icon={<LibraryAddGlyph />}
            onClick={onPickFolder}
          />
          <IconButton
            ref={shareRef}
            size="sm"
            aria-label="分享"
            aria-haspopup="menu"
            aria-expanded={shareOpen}
            loading={sharing}
            icon={<ShareGlyph />}
            onClick={onShare}
          />
          {children}
          <IconButton
            size="sm"
            aria-label="播放幻灯片"
            aria-haspopup="dialog"
            icon={<SlideshowGlyph />}
            disabled={!onSlideshow}
            onClick={onSlideshow}
          />
          {canTranslate && (
            <IconButton
              size="sm"
              toggle
              selected={translationShown}
              loading={translationBusy}
              aria-label="图片翻译"
              icon={<TranslateGlyph />}
              onClick={onTranslate}
            />
          )}
          <a
            ref={derpiRef as Ref<HTMLAnchorElement>}
            {...derpiProps}
            href={imageId ? `https://trixiebooru.org/${imageId}` : 'https://trixiebooru.org/'}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="在 Derpibooru 查看（在新标签页打开）"
            data-ripple="inner"
            className={PASSIVE_ACTION_ICON_CLASS}
          >
            <span data-ripple-host="" aria-hidden="true" />
            <OpenInNewGlyph aria-hidden="true" />
          </a>
          {derpiTooltip}
          <IconButton size="sm" aria-label="举报" icon={<FlagGlyph />} onClick={onReport} />
        </div>
      </div>
    </div>
  );
}

/** Shared by the Stage, loading view and live detail; see docs/hero.md#data-and-handoff. */
export default function DetailActions(props: DetailActionsProps) {
  if (props.passive) {
    return (
      <DetailActionsPassive
        canTranslate={props.canTranslate ?? true}
        isVideo={props.isVideo ?? false}
        center={props.center}
      />
    );
  }
  return <DetailActionsLive {...props} />;
}

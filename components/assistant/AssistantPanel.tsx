'use client';

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
} from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import {
  MdAccountCircle,
  MdAdd,
  MdAddPhotoAlternate,
  MdArrowDownward,
  MdAutoAwesome,
  MdBuild,
  MdCheck,
  MdCheckCircleOutline,
  MdChevronRight,
  MdClose,
  MdContentCopy,
  MdDeleteOutline,
  MdErrorOutline,
  MdExplore,
  MdFavoriteBorder,
  MdHistory,
  MdImage,
  MdOutlineSettings,
  MdRefresh,
  MdSend,
  MdStop,
  MdTaskAlt,
  MdVerifiedUser,
} from 'react-icons/md';
import SidePanel from '@/components/SidePanel';
import Sheet from '@/components/Sheet';
import ScrollArea from '@/components/ScrollArea';
import Button from '@/components/Button';
import IconButton from '@/components/IconButton';
import Card from '@/components/Card';
import Collapse from '@/components/Collapse';
import ChatBubble from '@/components/ChatBubble';
import { Textarea } from '@/components/Input';
import MarkdownRenderer, { warmMarkdownDocument } from '@/components/MarkdownRenderer';
import type { PicLightboxSlide } from '@/components/PicLightbox';
import EmptyState from '@/components/EmptyState';
import ErrorRetry from '@/components/ErrorRetry';
import LoadingIndicator, { PageLoadingIndicator } from '@/components/LoadingIndicator';
import Spinner from '@/components/Spinner';
import { useTooltip } from '@/components/Tooltip';
import { showToast } from '@/components/Toast';
import { useConfirm } from '@/components/ConfirmDialog';
import { settingsHref, requestSettingsSection } from '@/app/settings/tabs';
import { useSession, useMediaQuery, readToken, updateUserInfo } from '@/lib/hooks';
import { MEDIA } from '@/lib/constants';
import { formatExactCount } from '@/lib/format';
import { motionTier } from '@/lib/appearance';
import {
  compactingStatusText,
  createAssistantSession,
  REPLYING_STATUS,
  THINKING_STATUS,
} from '@/lib/assistant/session';
import { formatAssistantMarkdown, splitStreamingMarkdown } from '@/lib/assistant/format';
import {
  compressAssistantImage,
  MAX_TOTAL_CHAT_IMAGE_BYTES,
  resolveInputImageMime,
} from '@/lib/assistant/imageCompress';
import { actionLabel, actionSupported, toolLabel } from '@/lib/assistant/actions';
import { assistantQuota } from '@/lib/assistant/queries';
import { useJournalText } from '@/lib/assistant/useJournal';
import { newRequestId, parseExchange, writeJournalText } from '@/lib/assistant/journal';
import { AssistantRefusal, exchangeAssistantQuota } from '@/lib/api/assistant';
import { apiErrorMessage } from '@/lib/api/errors';
import { coinTransactions, faveFolders, tasks } from '@/lib/resources';
import {
  MAX_CHAT_IMAGES,
  MAX_MESSAGE,
  type AssistantLiveTool,
  type AssistantMessage,
  type AssistantMessageImage,
  type AssistantQuota,
  type AssistantReceipt,
} from '@/lib/assistant/protocol';
import { ICON } from '@/lib/icons';
import { isImeEvent } from '@/lib/ime';
import { useKeyboardViewport } from '@/lib/keyboardInset';
import { useResource, SKIP } from '@/lib/resource';
import { settle } from '@/lib/settle';
import { cn, copyText } from '@/lib/utils';
import QuotaExchangeDialog from './QuotaExchangeDialog';
import ThinkingBlock from './ThinkingBlock';
import styles from './AssistantPanel.module.css';

const PicLightbox = dynamic(() => import('@/components/PicLightbox'), { ssr: false });

/** Matches `/messages` (`ChatComposer`): 48dp single line growing up to 160px before scrolling. */
const MIN_COMPOSER_HEIGHT = 48;
const MAX_COMPOSER_HEIGHT = 160;
/** Show the character counter once a draft approaches the composer's 2000-char cap. */
const COUNTER_THRESHOLD = Math.floor(MAX_MESSAGE * 0.75);
/** Number of recent messages shown before expanding full history. */
const RECENT_MESSAGE_COUNT = 6;

const STARTER_PROMPTS = [
  {
    id: 'tasks',
    label: '查看今日任务与金币',
    hint: '汇总未领取奖励与当前金币余额',
    prompt: '看看我今天的任务进度和金币余额',
    icon: 'task',
  },
  {
    id: 'favorites',
    label: '查看我的收藏夹',
    hint: '列出收藏夹分类与图片数量',
    prompt: '帮我查看我的收藏夹里有哪些分类',
    icon: 'favorites',
  },
  {
    id: 'account',
    label: '查询账号与额度',
    hint: '查看当前等级经验与彩彩 AI 剩余额度',
    prompt: '帮我查一下我的账号等级和彩彩 AI 剩余额度',
    icon: 'account',
  },
  {
    id: 'subscriptions',
    label: '打开标签订阅页',
    hint: '直达站内页面查看关注标签更新',
    prompt: '带我去标签订阅页面看看',
    icon: 'explore',
  },
] as const;

type StarterIcon = (typeof STARTER_PROMPTS)[number]['icon'];

function starterIcon(kind: StarterIcon, size: number = ICON.control) {
  switch (kind) {
    case 'task':
      return <MdTaskAlt size={size} />;
    case 'favorites':
      return <MdFavoriteBorder size={size} />;
    case 'account':
      return <MdAccountCircle size={size} />;
    case 'explore':
      return <MdExplore size={size} />;
  }
}

const MemoizedMarkdownBlock = memo(function MemoizedMarkdownBlock({ content }: { content: string }) {
  return <MarkdownRenderer content={content} />;
});

/**
 * Incremental Markdown renderer for live assistant replies.
 *
 * Completed paragraphs/blocks stay memoized so incoming SSE tokens only re-parse the trailing
 * active block instead of re-running remark/rehype over the full reply on every frame.
 */
const StreamingMarkdown = memo(function StreamingMarkdown({ content, active }: { content: string; active: boolean }) {
  const formatted = formatAssistantMarkdown(content, active);
  const { settled, active: tail } = splitStreamingMarkdown(formatted);
  return (
    <div
      className={cn(
        styles.assistantProse,
        active && tail && styles.streamingActive,
        'max-w-full min-w-0 space-y-2 text-body-m wrap-anywhere',
      )}
    >
      {settled.map((block, idx) => (
        <MemoizedMarkdownBlock key={idx} content={block} />
      ))}
      {tail ? (
        <div>
          <MarkdownRenderer content={tail} />
        </div>
      ) : null}
    </div>
  );
});

/**
 * Memoized completed history message row so 60fps live streaming updates only reconcile the active
 * trailing block without re-rendering or re-parsing earlier messages in the conversation thread.
 */
const MemoizedMessageRow = memo(function MemoizedMessageRow({
  message,
  index,
  startOfRun,
  endOfRun,
  busy,
  isOpen,
  onPreview,
  onDelete,
}: {
  message: AssistantMessage;
  index: number;
  startOfRun: boolean;
  endOfRun: boolean;
  busy: boolean;
  isOpen: boolean;
  onPreview: (slides: PicLightboxSlide[], index: number) => void;
  onDelete: (id: string) => void;
}) {
  const [failedSrcs, setFailedSrcs] = useState<string[]>([]);
  const handleImageError = useCallback((src: string) => {
    setFailedSrcs((prev) => (prev.includes(src) ? prev : [...prev, src]));
  }, []);
  const own = message.role === 'user';
  const formatted = own ? message.content : formatAssistantMarkdown(message.content);
  const deleteAction = message.id ? (
    <IconButton
      size="sm"
      variant="danger-quiet"
      aria-label={`删除第 ${index + 1} 条消息`}
      disabled={busy}
      icon={<MdDeleteOutline />}
      onClick={() => onDelete(message.id)}
    />
  ) : null;

  if (own) {
    const images = message.images;
    const hasText = Boolean(formatted.trim());
    const imageOnlyPreview = Boolean(images?.length && !hasText && hasPreviewImages(images, failedSrcs));
    return (
      <li className={cn('group', index > 0 && (startOfRun ? 'mt-5' : 'mt-0.5'))}>
        <ChatBubble
          own
          attachment={imageOnlyPreview}
          startOfRun={startOfRun}
          endOfRun={endOfRun}
          aside={
            deleteAction && (
              <span className="hover-reveal inline-flex transition-opacity spring-fast-effects">{deleteAction}</span>
            )
          }
        >
          {images?.length ? (
            hasText ? (
              <div className="flex flex-col gap-2">
                <MessageImageGrid
                  images={images}
                  insideBubble
                  failedSrcs={failedSrcs}
                  onImageError={handleImageError}
                  onPreview={onPreview}
                />
                <span>{formatted}</span>
              </div>
            ) : (
              <MessageImageGrid
                images={images}
                insideBubble={false}
                failedSrcs={failedSrcs}
                onImageError={handleImageError}
                onPreview={onPreview}
              />
            )
          ) : (
            formatted
          )}
        </ChatBubble>
      </li>
    );
  }

  const visibleReceipts = filterVisibleReceipts(message.receipts, message.tools);
  return (
    <li className={cn('group flex flex-col', index > 0 && (startOfRun ? 'mt-5' : 'mt-1.5'))}>
      {startOfRun && <AssistantEyebrow />}
      <ChatBubble own={false} plain rich startOfRun={startOfRun} endOfRun={endOfRun}>
        <div className="flex w-full min-w-0 flex-col gap-2.5">
          {message.thinking && <ThinkingBlock text={message.thinking} paused={!isOpen} />}
          {message.tools?.length ? (
            <div className="flex flex-wrap gap-1.5">
              {message.tools.map((tool) => (
                <LiveToolRow key={tool.id} tool={tool} />
              ))}
            </div>
          ) : null}
          {visibleReceipts.length ? <MessageReceiptList receipts={visibleReceipts} /> : null}
          {formatted ? (
            <div className={styles.assistantProse}>
              <MarkdownRenderer content={formatted} />
            </div>
          ) : null}
        </div>
      </ChatBubble>
      {(formatted || deleteAction) && (
        <div className="hover-reveal mt-1 flex items-center gap-0.5 transition-opacity spring-fast-effects">
          {formatted && <CopyReplyButton text={formatted} />}
          {deleteAction}
        </div>
      )}
    </li>
  );
});

/** Compact interactive quota summary pill in the top bar; clicking opens the exchange dialog. */
function QuotaPill({
  quota,
  pendingExchange,
  disabled,
  onOpen,
}: {
  quota: AssistantQuota;
  pendingExchange: boolean;
  disabled: boolean;
  onOpen: () => void;
}) {
  const empty = quota.remaining === 0;
  const label = pendingExchange
    ? '待核对兑换'
    : empty
      ? '额度已用完 · 兑换'
      : `剩余 ${formatExactCount(quota.remaining)} 点`;
  const hint = pendingExchange
    ? '上次兑换结果尚未确认，点击核对'
    : `剩余 ${formatExactCount(quota.remaining)} 点，点击兑换彩彩额度`;
  const { anchorRef, anchorProps, tooltip } = useTooltip(disabled ? undefined : hint);

  return (
    <>
      <button
        ref={(node) => {
          anchorRef.current = node;
        }}
        type="button"
        disabled={disabled}
        onClick={onOpen}
        aria-label={hint}
        data-ripple="inner"
        {...anchorProps}
        className={cn(
          'touch-target-block inline-flex h-6 max-w-full items-center gap-1 rounded-full px-2.5 text-label-s tabular-nums',
          'select-none touch-manipulation transition-[background-color,color] spring-fast-effects',
          'focus-visible:outline-hidden focus-visible:ring-2 focus-ring forced-boundary',
          disabled ? 'cursor-not-allowed disabled-content' : 'state-layer cursor-pointer',
          empty || pendingExchange
            ? 'bg-warning-container text-on-warning-container ripple-warning'
            : 'bg-surface-container-high text-on-surface-variant',
        )}
      >
        <span data-ripple-host="" aria-hidden="true" />
        <span className="truncate">{label}</span>
      </button>
      {tooltip}
    </>
  );
}

/** Subtle speaker mark anchoring full-width assistant prose, thinking traces and tool calls. */
function AssistantEyebrow() {
  return (
    <div className="mb-1.5 flex items-center gap-1.5 text-label-s text-on-surface-variant" aria-hidden="true">
      <MdAutoAwesome size={ICON.dense} className="shrink-0 text-primary-ink" />
      <span>彩彩 AI</span>
    </div>
  );
}

/** A tool call inside the live reply or settled turn, styled as a calm M3 tonal status pill. */
function LiveToolRow({
  tool,
  running = false,
  pending = false,
}: {
  tool: AssistantLiveTool;
  running?: boolean;
  pending?: boolean;
}) {
  const isError = tool.ok === false;
  const isSuccess = tool.ok === true;
  const isRunning = running && tool.ok === undefined;
  const isWaiting = !isRunning && pending && tool.ok === undefined;
  const label = toolLabel(tool.name, tool.arguments);

  return (
    <div
      className={cn(
        'inline-flex min-h-8 max-w-full items-center gap-2 rounded-full px-3 py-1 text-label-m forced-boundary',
        isError
          ? 'bg-error-container text-on-error-container'
          : isRunning || isWaiting
            ? 'bg-surface-container-high text-on-surface'
            : 'bg-surface-container text-on-surface-variant',
      )}
    >
      {isRunning ? (
        <Spinner size="sm" tone="primary" />
      ) : isSuccess ? (
        <MdCheckCircleOutline size={ICON.dense} aria-hidden="true" className="shrink-0 text-success" />
      ) : isError ? (
        <MdErrorOutline size={ICON.dense} aria-hidden="true" className="shrink-0" />
      ) : (
        <MdBuild size={ICON.dense} aria-hidden="true" className="shrink-0 text-on-surface-variant" />
      )}
      <span className="min-w-0 truncate">{label}</span>
      {isRunning && <span className="shrink-0 text-label-s text-on-surface-variant">执行中…</span>}
      {isWaiting && <span className="shrink-0 text-label-s text-on-surface-variant">待确认</span>}
      {isError && <span className="shrink-0 text-label-s">失败</span>}
    </div>
  );
}

/** Extract image files from a clipboard or drag payload, falling back to file extensions. */
function extractTransferImages(data: DataTransfer | null): File[] {
  if (!data) return [];
  const fromItems: File[] = [];
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) fromItems.push(file);
    }
  }
  if (fromItems.length) return fromItems;
  return Array.from(data.files ?? []).filter((file) => resolveInputImageMime(file.type, file.name) !== null);
}

function dataTransferHasFiles(data: DataTransfer | null): boolean {
  return Boolean(data && Array.from(data.types ?? []).includes('Files'));
}

export function imageDisplaySrc(image: AssistantMessageImage): string | undefined {
  return image.previewUrl ?? image.url;
}

export function hasPreviewImages(
  images?: readonly AssistantMessageImage[],
  failedSrcs: readonly string[] = [],
): boolean {
  return Boolean(
    images?.some((image) => {
      const src = imageDisplaySrc(image);
      return Boolean(src && !failedSrcs.includes(src));
    }),
  );
}

/** Renders attached images inside a user turn: live/R2 preview thumbnails or fallback metadata pill. */
export function MessageImageGrid({
  images,
  insideBubble,
  onPreview,
  failedSrcs,
  onImageError,
}: {
  images: readonly AssistantMessageImage[];
  insideBubble: boolean;
  onPreview: (slides: PicLightboxSlide[], index: number) => void;
  failedSrcs?: readonly string[];
  onImageError?: (src: string) => void;
}) {
  const [localFailedSrcs, setLocalFailedSrcs] = useState<string[]>([]);
  const broken = failedSrcs ?? localFailedSrcs;
  const reportError = (src: string) => {
    if (onImageError) {
      onImageError(src);
      return;
    }
    setLocalFailedSrcs((prev) => (prev.includes(src) ? prev : [...prev, src]));
  };

  const liveImages = images.flatMap((image) => {
    const src = imageDisplaySrc(image);
    return src && !broken.includes(src) ? [{ ...image, src }] : [];
  });
  if (liveImages.length > 0) {
    const slides: PicLightboxSlide[] = liveImages.map((image, idx) => ({
      src: image.src,
      alt: `已发送的图片 ${idx + 1}`,
      ...(image.width ? { width: image.width } : {}),
      ...(image.height ? { height: image.height } : {}),
    }));
    if (liveImages.length === 1) {
      const single = liveImages[0];
      return (
        <button
          type="button"
          onClick={() => onPreview(slides, 0)}
          aria-label="查看大图"
          data-ripple="inner"
          className={cn(
            'state-layer block max-w-52 overflow-hidden bg-surface-container-highest forced-boundary',
            insideBubble ? 'rounded-sm' : 'rounded-lg',
            'cursor-pointer select-none touch-manipulation focus-visible:outline-hidden focus-visible:ring-2 focus-ring',
          )}
        >
          <span data-ripple-host="" aria-hidden="true" />
          {/* eslint-disable-next-line @next/next/no-img-element -- ephemeral blob: or R2 custom-domain attachment preview */}
          <img
            src={single.src}
            alt="已发送的图片 1"
            width={single.width}
            height={single.height}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => reportError(single.src)}
            className="block max-h-52 w-auto max-w-full object-cover"
          />
        </button>
      );
    }
    return (
      <div className="grid w-56 max-w-full grid-cols-2 gap-1.5">
        {liveImages.map((image, idx) => (
          <button
            key={image.id ?? `${image.src}-${idx}`}
            type="button"
            onClick={() => onPreview(slides, idx)}
            aria-label={`查看第 ${idx + 1} 张图片`}
            data-ripple="inner"
            className={cn(
              'state-layer aspect-square overflow-hidden bg-surface-container-highest forced-boundary',
              insideBubble ? 'rounded-sm' : 'rounded-md',
              'cursor-pointer select-none touch-manipulation focus-visible:outline-hidden focus-visible:ring-2 focus-ring',
            )}
          >
            <span data-ripple-host="" aria-hidden="true" />
            {/* eslint-disable-next-line @next/next/no-img-element -- ephemeral blob: or R2 custom-domain attachment preview */}
            <img
              src={image.src}
              alt={`已发送的图片 ${idx + 1}`}
              width={image.width}
              height={image.height}
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              onError={() => reportError(image.src)}
              className="size-full object-cover"
            />
          </button>
        ))}
      </div>
    );
  }

  const single = images.length === 1 ? images[0] : null;
  const summary =
    single && single.width && single.height
      ? `已附带 1 张图片 · ${single.width}×${single.height}`
      : `已附带 ${images.length} 张图片`;

  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center gap-1.5 text-label-m tabular-nums',
        insideBubble && 'rounded-sm bg-surface-container-low px-2.5 py-1 text-on-surface-variant forced-boundary',
      )}
    >
      <MdImage size={ICON.dense} aria-hidden="true" className="shrink-0" />
      <span className="truncate">{summary}</span>
    </span>
  );
}

const READONLY_TOOL_PILL_RECEIPTS = new Set(['get_page_controls', 'interact_page', 'open_search', 'open_image']);

/**
 * Filter receipts to display inline inside a turn. Successful read-only navigation/inspection
 * receipts already represented by a `LiveToolRow` pill are suppressed to avoid stacking a duplicate
 * box beneath the pill; failures, write receipts, and tool-less turns remain visible.
 */
function filterVisibleReceipts(
  receipts: readonly AssistantReceipt[] | undefined,
  tools: readonly AssistantLiveTool[] | undefined,
): AssistantReceipt[] {
  if (!receipts?.length) return [];
  const toolNames = new Set((tools ?? []).map((tool) => tool.name));
  return receipts.filter(
    (receipt) => !(receipt.ok && READONLY_TOOL_PILL_RECEIPTS.has(receipt.name) && toolNames.has(receipt.name)),
  );
}

function MessageReceiptList({ receipts }: { receipts: readonly AssistantReceipt[] }) {
  if (!receipts.length) return null;
  return (
    <ul
      className="flex flex-col gap-1.5 rounded-md bg-surface-container px-3.5 py-2.5 text-body-s text-on-surface-variant forced-boundary"
      aria-label="操作结果"
    >
      {receipts.slice(-8).map((receipt, index) => (
        <li key={`${receipt.task_id}:${receipt.call_id}:${index}`} className="flex items-start gap-2">
          {receipt.ok ? (
            <MdCheckCircleOutline size={ICON.dense} aria-hidden="true" className="mt-0.5 shrink-0 text-success" />
          ) : (
            <MdErrorOutline size={ICON.dense} aria-hidden="true" className="mt-0.5 shrink-0 text-error" />
          )}
          <span className="min-w-0 wrap-anywhere">{receipt.summary}</span>
        </li>
      ))}
    </ul>
  );
}

/** Copies an assistant reply with brief visual check feedback and a shared toast. */
function CopyReplyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  async function handleCopy() {
    const ok = await copyText(text);
    if (!ok) {
      showToast('复制失败', 'error');
      return;
    }
    setCopied(true);
    showToast('已复制回复', 'success');
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setCopied(false);
    }, 1800);
  }

  return (
    <IconButton
      size="sm"
      variant="standard"
      aria-label="复制回复"
      icon={copied ? <MdCheck className="text-success" /> : <MdContentCopy />}
      onClick={() => void handleCopy()}
    />
  );
}

export default function AssistantPanel({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const { token, user } = useSession();
  if (!token || !user?.id) return null;
  return <Conversation key={token} token={token} accountId={String(user.id)} isOpen={isOpen} onClose={onClose} />;
}

function Conversation({
  token,
  accountId,
  isOpen,
  onClose,
}: {
  token: string;
  accountId: string;
  isOpen: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const [session] = useState(() =>
    createAssistantSession(token, accountId, {
      active: () => !document.hidden && assistantQuota.peek({ token }).data?.user_enabled !== false,
      navigate: (href) => {
        const target = new URL(href, window.location.href);
        target.searchParams.sort();
        const arrived = () => {
          const current = new URL(window.location.href);
          current.searchParams.sort();
          return current.pathname === target.pathname && current.search === target.search;
        };
        if (arrived()) return Promise.resolve();
        router.push(href, { scroll: false });
        const start = performance.now();
        return new Promise<void>((resolve, reject) => {
          const check = () => {
            if (readToken() !== token || document.hidden) {
              reject(new Error('会话已暂停，未继续执行后续操作'));
              return;
            }
            if (arrived()) {
              resolve();
              return;
            }
            if (performance.now() - start > 30000) {
              reject(new Error('页面尚未完成切换，请先核对当前页面'));
              return;
            }
            requestAnimationFrame(check);
          };
          requestAnimationFrame(check);
        });
      },
    }),
  );
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  /* The folder names a confirmation card shows instead of bare ids (review P5-O2), read only while
     a card is waiting for an answer. */
  const folderList = useResource(faveFolders, state.task?.pending_id ? { token } : SKIP);
  const folderName = (id: number) => folderList.data?.folders.find((folder) => folder.id === id)?.name;
  const quota = useResource(assistantQuota, state.available ? { token } : SKIP);
  const pendingExchange = parseExchange(useJournalText(accountId, 'exchange'));
  const desktop = useMediaQuery(MEDIA.sm, true);
  const finePointer = useMediaQuery(MEDIA.pointerFine);
  const [history, setHistory] = useState(false);
  const [headerDivided, setHeaderDivided] = useState(false);
  const [showScrollDown, setShowScrollDown] = useState(false);
  const [compressingCount, setCompressingCount] = useState(0);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [lightbox, setLightbox] = useState<{ slides: PicLightboxSlide[]; index: number } | null>(null);
  const [exchangeOpen, setExchangeOpen] = useState(false);
  const [exchangeCoinsInput, setExchangeCoinsInput] = useState('1');
  const [exchangeBusy, setExchangeBusy] = useState(false);
  const [exchangeError, setExchangeError] = useState<unknown>();
  const exchangeLock = useRef(false);
  const { confirm, confirmDialog } = useConfirm();
  const log = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);
  const activeCompressingRef = useRef(0);
  const focusPending = useRef(false);
  const interacted = useRef(false);
  const nearEnd = useRef(true);
  const lastScrollTop = useRef(0);
  const touchStartY = useRef<number | null>(null);
  const programmaticScroll = useRef(false);
  const attached = useRef(false);

  const text = state.pending?.message ?? state.draft;

  const close = () => {
    dragDepthRef.current = 0;
    setDraggingFiles(false);
    setLightbox(null);
    setShowScrollDown(false);
    setHeaderDivided(false);
    session.setActive(false);
    onClose();
  };

  const openLightbox = useCallback((slides: PicLightboxSlide[], index: number) => {
    if (!slides.length) return;
    setLightbox({ slides, index });
  }, []);

  const handleDeleteMessage = useCallback(
    (id: string) => {
      void (async () => {
        if (
          (await confirm({
            title: '确认删除',
            message: '确定要删除此条聊天记录吗？',
            tone: 'danger',
          })) &&
          readToken() === token
        ) {
          await session.removeMessage(id);
          if (readToken() === token && !session.getSnapshot().error) {
            showToast('已删除消息', 'success');
          }
        }
      })();
    },
    [confirm, session, token],
  );

  function openAssistantSettings() {
    close();
    requestSettingsSection('assistant');
    router.push(settingsHref('account'), { scroll: false });
  }

  useEffect(() => {
    session.setActive(isOpen);
    if (isOpen) {
      focusPending.current = true;
      interacted.current = false;
      nearEnd.current = true;
    }
    if (isOpen && !session.getSnapshot().ready) void session.restore();
    /* The reply stream is Markdown; start the renderer's chunk while the visitor is still
       typing, so the first delta is formatted rather than waiting on a lazy boundary. */
    if (isOpen) void warmMarkdownDocument();
  }, [session, isOpen]);

  /* Auto-focus the composer on open only on desktop with a fine pointer so mobile sheets never
     spring the software keyboard uninvited (matches `/messages` `ChatComposer`). */
  useEffect(() => {
    if (
      isOpen &&
      desktop &&
      finePointer &&
      state.available &&
      !state.loading &&
      focusPending.current &&
      !interacted.current
    ) {
      focusPending.current = false;
      composer.current?.focus({ preventScroll: true });
    }
  }, [isOpen, desktop, finePointer, state.available, state.loading]);

  useEffect(() => {
    attached.current = true;
    return () => {
      attached.current = false;
      queueMicrotask(() => {
        if (!attached.current) session.dispose();
      });
    };
  }, [session]);

  useEffect(() => {
    if (isOpen && quota.data && (!quota.data.enabled || !quota.data.user_enabled)) onClose();
  }, [isOpen, quota.data, onClose]);

  useLayoutEffect(() => {
    const node = log.current;
    if (!node) return;
    if (nearEnd.current) {
      const remaining = node.scrollHeight - node.scrollTop - node.clientHeight;
      if (remaining > 1) {
        programmaticScroll.current = true;
        node.scrollTop = node.scrollHeight;
        lastScrollTop.current = node.scrollTop;
        queueMicrotask(() => {
          programmaticScroll.current = false;
        });
      }
    }
    const nextDivided = node.scrollTop > 2;
    queueMicrotask(() => setHeaderDivided((prev) => (prev === nextDivided ? prev : nextDivided)));
  }, [
    isOpen,
    state.messages,
    state.receipts,
    state.pending,
    state.task,
    state.error,
    state.compacting,
    state.streaming,
    state.tools,
    state.live,
    history,
  ]);

  /* A commit cannot know how tall the rows will be: a picture decodes after it, the composer's
     draft takes lines away from the view, the sheet's keyboard inset changes its height. While
     the reader is at the end, each of those keeps the end in view. */
  useLayoutEffect(() => {
    const node = log.current;
    const content = node?.firstElementChild;
    if (!node || !content) return;
    const observer = new ResizeObserver(() => {
      if (!nearEnd.current) return;
      const remaining = node.scrollHeight - node.scrollTop - node.clientHeight;
      if (remaining <= 1) return;
      programmaticScroll.current = true;
      node.scrollTop = node.scrollHeight;
      lastScrollTop.current = node.scrollTop;
      setShowScrollDown(false);
      queueMicrotask(() => {
        programmaticScroll.current = false;
      });
    });
    observer.observe(content);
    observer.observe(node);
    return () => observer.disconnect();
  }, [isOpen]);

  /* Fallback auto-grow for engines without CSS `field-sizing: content` (Chrome 109, Safari 16.4, Firefox). */
  useLayoutEffect(() => {
    const node = composer.current;
    if (!node) return;
    if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('field-sizing', 'content')) {
      return;
    }
    node.style.height = 'auto';
    if (node.scrollHeight > 0) {
      node.style.height = `${Math.max(MIN_COMPOSER_HEIGHT, Math.min(node.scrollHeight, MAX_COMPOSER_HEIGHT))}px`;
    }
  }, [text, isOpen]);

  const { inset: keyboardInset, viewportHeight } = useKeyboardViewport(isOpen && !desktop);

  useEffect(() => {
    if (!isOpen || desktop || keyboardInset <= 0 || viewportHeight <= 0) return;
    const root = document.documentElement;
    /* `Sheet` already owns the bottom keyboard inset on its wrapper, so only mirror the
       available visual-viewport height for `.sheet`'s `max-height` cap without double-shifting. */
    root.style.setProperty('--picpony-assistant-height', `${Math.max(160, viewportHeight - 16)}px`);
    return () => {
      root.style.removeProperty('--picpony-assistant-height');
    };
  }, [isOpen, desktop, keyboardInset, viewportHeight]);

  const current = () => readToken() === token;

  function openExchange() {
    if (exchangeBusy || !quota.data) return;
    setExchangeError(undefined);
    setExchangeCoinsInput('1');
    setExchangeOpen(true);
  }

  /* Mirrors `AssistantSettings`'s journalled exchange flow using `settle()` so React Compiler keeps compiling this component. */
  async function submitExchange() {
    const amount = pendingExchange?.coins ?? Number(exchangeCoinsInput);
    if (exchangeLock.current || !quota.data || !Number.isSafeInteger(amount) || amount < 1 || amount > 100000) return;
    if (!pendingExchange && amount > quota.data.coins) return;
    if (!current()) return;
    exchangeLock.current = true;
    setExchangeBusy(true);
    setExchangeError(undefined);

    const request = pendingExchange ?? {
      coins: amount,
      requestId: newRequestId(),
      revision: quota.data.revision,
      configRevision: quota.data.config_revision,
      pointsPerCoin: quota.data.points_per_coin,
    };

    const persisted = await settle(
      Promise.resolve().then(() => writeJournalText(accountId, 'exchange', JSON.stringify(request))),
    );
    if (!persisted.ok) {
      if (current()) setExchangeError(persisted.error);
      exchangeLock.current = false;
      setExchangeBusy(false);
      return;
    }

    const outcome = await settle(exchangeAssistantQuota(token, request));
    if (!outcome.ok) {
      if (current() && outcome.error instanceof AssistantRefusal) {
        await settle(Promise.resolve().then(() => writeJournalText(accountId, 'exchange', null)));
      }
      if (current()) setExchangeError(outcome.error);
      exchangeLock.current = false;
      setExchangeBusy(false);
      return;
    }

    if (current()) {
      assistantQuota.write({ token }, outcome.value);
      updateUserInfo(token, { coins: outcome.value.coins });
      await settle(Promise.resolve().then(() => writeJournalText(accountId, 'exchange', null)));
      tasks.expire({ token });
      coinTransactions.expire();
      showToast('已兑换额度', 'success');
      setExchangeOpen(false);
    }
    exchangeLock.current = false;
    setExchangeBusy(false);
  }

  async function handleClearHistory() {
    if (
      (await confirm({
        title: '确认清空',
        message: '确定要清空当前会话的全部聊天记录吗？此操作无法恢复。',
        tone: 'danger',
      })) &&
      current()
    ) {
      setHistory(false);
      setHeaderDivided(false);
      setShowScrollDown(false);
      await session.clear();
      if (current() && !session.getSnapshot().error) {
        showToast('已清空聊天记录', 'success');
      }
    }
  }

  const messages = history ? state.messages : state.messages.slice(-RECENT_MESSAGE_COUNT);
  const hiddenCount = history ? 0 : Math.max(0, state.messages.length - messages.length);
  const canStop = Boolean(state.task && !state.task.pending_id && !state.pending);
  const canAttachImages = state.available && !state.loading && !state.busy && !state.pending && !state.task;
  const attachmentSlotsUsed = state.attachments.length + compressingCount;
  const pendingLostImages = Boolean(state.pending?.imageCount && state.pendingImages.length === 0);
  const canSend =
    state.available &&
    !state.loading &&
    !state.busy &&
    !state.task &&
    quota.data?.user_enabled !== false &&
    (state.pending !== null || quota.data?.remaining !== 0);
  const hasDraftContent = Boolean(
    text.trim() || (state.pending ? state.pendingImages.length > 0 : state.attachments.length > 0),
  );
  const canSubmit = canSend && hasDraftContent && !pendingLostImages && compressingCount === 0;

  async function addImageFiles(files: File[]) {
    if (!files.length || !canAttachImages || !current()) return;
    const snap = session.getSnapshot();
    const remaining = Math.max(0, MAX_CHAT_IMAGES - snap.attachments.length - activeCompressingRef.current);
    if (remaining === 0) {
      showToast(`单次最多添加 ${MAX_CHAT_IMAGES} 张图片`, 'info');
      return;
    }
    const batch = files.slice(0, remaining);
    if (files.length > remaining) {
      showToast(`单次最多添加 ${MAX_CHAT_IMAGES} 张图片`, 'info');
    }

    activeCompressingRef.current += batch.length;
    setCompressingCount(activeCompressingRef.current);

    let firstError = '';
    for (const file of batch) {
      const outcome = await settle(compressAssistantImage(file));
      activeCompressingRef.current = Math.max(0, activeCompressingRef.current - 1);
      if (attached.current) setCompressingCount(activeCompressingRef.current);

      if (!outcome.ok) {
        if (!firstError) firstError = apiErrorMessage(outcome.error, '图片处理失败，请重试');
        continue;
      }
      const compressed = outcome.value;
      if (!current() || !attached.current) {
        URL.revokeObjectURL(compressed.previewUrl);
        continue;
      }
      const existingBytes = session.getSnapshot().attachments.reduce((sum, item) => sum + item.bytes, 0);
      if (existingBytes + compressed.bytes > MAX_TOTAL_CHAT_IMAGE_BYTES) {
        URL.revokeObjectURL(compressed.previewUrl);
        if (!firstError) firstError = '所选图片总大小超出限制，请减少数量或更换图片';
        continue;
      }
      session.addAttachments([compressed]);
    }
    if (firstError && current() && attached.current) {
      showToast(firstError, 'error');
    }
  }

  function handleStarterPrompt(prompt: string) {
    if (!state.available || state.busy || state.pending || !current()) return;
    session.setDraft(prompt);
    if (canSend && compressingCount === 0) {
      nearEnd.current = true;
      setShowScrollDown(false);
      void session.send();
    } else {
      requestAnimationFrame(() => composer.current?.focus({ preventScroll: true }));
    }
  }

  function handleComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    /* Never intercept IME candidate confirmation, and consume Escape during composition so
       dismissing the candidate bar never closes the enclosing SidePanel or Sheet. */
    if (isImeEvent(event)) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    const mod = event.ctrlKey || event.metaKey;
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      if (canSubmit) event.currentTarget.form?.requestSubmit();
      return;
    }
    if (event.key === 'Enter' && mod && !event.altKey) {
      event.preventDefault();
      if (canSubmit) event.currentTarget.form?.requestSubmit();
    }
  }

  function handleComposerPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const images = extractTransferImages(event.clipboardData);
    if (!images.length) return;
    const hasPlainText = Boolean(event.clipboardData.getData('text/plain'));
    if (!hasPlainText) event.preventDefault();
    if (canAttachImages) void addImageFiles(images);
  }

  function handleDragEnter(event: DragEvent<HTMLDivElement>) {
    if (!canAttachImages || !dataTransferHasFiles(event.dataTransfer)) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setDraggingFiles(true);
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    if (!canAttachImages || !dataTransferHasFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    if (!dataTransferHasFiles(event.dataTransfer)) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDraggingFiles(false);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    if (!dataTransferHasFiles(event.dataTransfer)) return;
    event.preventDefault();
    dragDepthRef.current = 0;
    setDraggingFiles(false);
    if (!canAttachImages) return;
    const dropped = Array.from(event.dataTransfer.files ?? []);
    if (dropped.length) void addImageFiles(dropped);
  }

  function scrollToBottom() {
    const node = log.current;
    if (!node) return;
    nearEnd.current = true;
    setShowScrollDown(false);
    node.scrollTo({
      top: node.scrollHeight,
      behavior: motionTier('feedback') === 'off' ? 'auto' : 'smooth',
    });
  }

  /* Treat `!state.ready` as initial loading too so the opening render before `restore()` never
     flashes the welcome view for one frame. */
  const isThreadLoading =
    (state.loading || !state.ready) &&
    !state.error &&
    !state.messages.length &&
    !state.pending &&
    !state.compacting &&
    !state.live.length &&
    !state.streaming;
  const liveVisibleReceipts = filterVisibleReceipts(state.receipts, state.tools);
  const hasTrailing = Boolean(
    state.pending ||
    state.compacting ||
    state.live.length > 0 ||
    state.streaming ||
    state.task ||
    liveVisibleReceipts.length > 0 ||
    state.error,
  );
  const isWelcome = !isThreadLoading && state.available && !messages.length && !hasTrailing;
  const isUnavailable = !isThreadLoading && state.ready && !state.available;
  const showHistoryToggle = state.available && (state.messages.length > RECENT_MESSAGE_COUNT || history);
  const showClearAction = state.available && state.messages.length > 0;
  const isStreamingTurn = state.busy || state.streamingActive;

  const thread = isThreadLoading ? (
    <PageLoadingIndicator size="inline" indicatorSize="md" paused={!isOpen} delay={120} label="正在加载对话…" />
  ) : isUnavailable ? (
    <EmptyState title={state.status || '彩彩 AI 暂不可用'} size="inline" />
  ) : isWelcome ? (
    <div className="mx-auto flex w-full max-w-sm flex-col items-center px-1 py-4">
      <div
        aria-hidden="true"
        className="inline-flex size-14 items-center justify-center rounded-lg bg-primary-container text-on-primary-container forced-boundary"
      >
        <MdAutoAwesome size={ICON.standard} />
      </div>
      <h3 className="mt-3.5 text-title-l text-on-surface">你好，我是彩彩 AI</h3>
      <p className="mt-1.5 text-center text-body-m text-on-surface-variant text-balance">
        帮你查任务金币、整理收藏夹，或直达站内页面
      </p>
      <div className="mt-6 w-full">
        <p className="mb-2 px-1 text-label-s text-on-surface-variant">试试这样问我</p>
        <div className="flex flex-col" role="group" aria-label="快捷提问">
          {STARTER_PROMPTS.map((item) => (
            <button
              key={item.id}
              type="button"
              disabled={state.busy || !state.available}
              onClick={() => handleStarterPrompt(item.prompt)}
              data-ripple="inner"
              className={cn(
                'm3-row group/prompt flex w-full items-center gap-3 bg-surface-container px-3.5 py-3 text-left',
                'select-none touch-manipulation transition-[background-color,color] spring-fast-effects',
                'focus-visible:outline-hidden focus-visible:ring-2 focus-ring',
                state.busy || !state.available ? 'cursor-not-allowed disabled-content' : 'state-layer cursor-pointer',
              )}
            >
              <span data-ripple-host="" aria-hidden="true" />
              <span
                aria-hidden="true"
                className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-surface-container-highest text-primary-ink"
              >
                {starterIcon(item.icon, ICON.control)}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-label-l text-on-surface">{item.label}</span>
                <span className="block truncate text-body-s text-on-surface-variant">{item.hint}</span>
              </span>
              <MdChevronRight
                size={ICON.control}
                aria-hidden="true"
                className="shrink-0 text-on-surface-variant transition-transform spring-fast-spatial group-hover/prompt:translate-x-0.5 no-motion:group-hover/prompt:translate-x-0"
              />
            </button>
          ))}
        </div>
      </div>
    </div>
  ) : !messages.length ? null : (
    /* A thread, read as /messages reads one: who spoke is the side and the cut corners, so a
       run of one speaker sits 2dp apart and a new speaker sits cleanly separated below.
       Only the visitor's own words are a bubble; 彩彩 answers as `plain` full-width prose. */
    <div className="flex flex-col">
      {hiddenCount > 0 && (
        <div className="mb-4 flex justify-center">
          <Button variant="text" size="xs" icon={<MdHistory />} onClick={() => setHistory(true)}>
            查看更早的 {hiddenCount} 条记录
          </Button>
        </div>
      )}
      <ol aria-label={history ? '全部聊天记录' : '最近对话'}>
        {messages.map((message, index) => (
          <MemoizedMessageRow
            key={message.id || `${message.role}-${hiddenCount + index}`}
            message={message}
            index={index}
            startOfRun={index === 0 || messages[index - 1].role !== message.role}
            endOfRun={index === messages.length - 1 || messages[index + 1].role !== message.role}
            busy={state.busy}
            isOpen={isOpen}
            onPreview={openLightbox}
            onDelete={handleDeleteMessage}
          />
        ))}
      </ol>
    </div>
  );

  const showCounter = text.length >= COUNTER_THRESHOLD;
  /* Context compaction and unavailable empty state are already rendered inside the conversation
     area above, so do not duplicate them in the composer strip above the text input. */
  const liveStatusText = state.compacting || !state.available ? '' : state.status;
  const quotaExhausted = !liveStatusText && !state.compacting && quota.data?.remaining === 0;
  const isLiveStatus =
    state.status === THINKING_STATUS ||
    state.status === REPLYING_STATUS ||
    state.status === '彩彩 AI 正在操作页面…' ||
    state.status === '彩彩 AI 正在执行操作…';
  const hasStatusStrip = Boolean(liveStatusText || quotaExhausted);
  const hasAttachmentStrip = state.attachments.length > 0 || compressingCount > 0;
  const submittingPending = state.busy && Boolean(state.pending);
  const showFooterHint = (desktop && state.available) || showCounter;
  const attachmentSlides: PicLightboxSlide[] = state.attachments.map((item) => ({
    src: item.previewUrl,
    alt: item.name,
    width: item.payload.width,
    height: item.payload.height,
  }));

  const content = (
    <div
      className={styles.conversation}
      data-assistant-conversation=""
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      onPointerDownCapture={() => {
        interacted.current = true;
      }}
      onKeyDownCapture={(event) => {
        if (event.key === 'Tab') interacted.current = true;
      }}
    >
      {draggingFiles && canAttachImages && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-3 z-20 flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-primary-ink bg-primary-container p-6 text-center text-on-primary-container shadow-e2 forced-boundary"
        >
          <span className="inline-flex size-12 items-center justify-center rounded-full bg-surface-container-low text-primary-ink">
            <MdAddPhotoAlternate size={ICON.standard} />
          </span>
          <p className="text-title-s">松开即可添加图片</p>
          <p className="text-body-s">最多 {MAX_CHAT_IMAGES} 张，支持 JPG、PNG、WebP、GIF，自动压缩</p>
        </div>
      )}
      {/* Top bar: calm identity + clickable quota pill + standard 40dp icon actions with scroll divider. */}
      <header
        data-divided={headerDivided ? '' : undefined}
        className={cn(
          'relative flex shrink-0 items-center justify-between gap-2',
          'after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-px after:transition-[background-color] after:spring-fast-effects data-divided:after:bg-outline-variant',
          desktop
            ? 'pl-5 pr-[max(0.75rem,env(safe-area-inset-right))] pt-[max(0.75rem,env(safe-area-inset-top))] pb-3'
            : 'pl-4 pr-2 pt-0 pb-2.5',
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <span
            aria-hidden="true"
            className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-primary-container text-on-primary-container forced-boundary"
          >
            <MdAutoAwesome size={ICON.control} />
          </span>
          <div className="flex min-w-0 flex-col items-start gap-0.5">
            <h2 className="max-w-full truncate text-title-m text-on-surface">彩彩 AI</h2>
            {quota.data ? (
              <QuotaPill
                quota={quota.data}
                pendingExchange={Boolean(pendingExchange)}
                disabled={exchangeBusy}
                onOpen={openExchange}
              />
            ) : isUnavailable ? (
              <span className="truncate text-label-s text-on-surface-variant">暂不可用</span>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {showHistoryToggle && (
            <IconButton
              size="md"
              toggle
              selected={history}
              aria-label="全部聊天记录"
              tooltip={history ? '已显示全部记录，点击仅看近期' : '查看全部聊天记录'}
              icon={<MdHistory />}
              onClick={() => setHistory((value) => !value)}
            />
          )}
          {showClearAction && (
            <IconButton
              size="md"
              variant="danger-quiet"
              aria-label="清空聊天记录"
              disabled={state.busy}
              icon={<MdDeleteOutline />}
              onClick={() => void handleClearHistory()}
            />
          )}
          {state.available && (
            <IconButton
              size="md"
              aria-label="彩彩 AI 设置"
              icon={<MdOutlineSettings />}
              onClick={openAssistantSettings}
            />
          )}
          <IconButton size="md" dismiss aria-label="关闭" icon={<MdClose />} onClick={close} />
        </div>
      </header>

      {/* Conversation stream: `data-no-sheet-drag` keeps touch scrolling inside the chat on phones. */}
      <div className="relative flex min-h-0 flex-1 flex-col" data-no-sheet-drag="">
        <ScrollArea
          axis="y"
          className="flex min-h-0 flex-1 flex-col"
          viewportRef={log}
          viewportClassName={cn(styles.messages, 'popover-scrollbar', desktop ? 'px-5 py-4' : 'px-4 py-3')}
          viewportProps={{
            role: 'log',
            'aria-label': '彩彩 AI 对话记录',
            onWheel: (event) => {
              if (event.deltaY < 0) nearEnd.current = false;
            },
            onTouchStart: (event) => {
              touchStartY.current = event.touches[0]?.clientY ?? null;
            },
            onTouchMove: (event) => {
              const startY = touchStartY.current;
              const currentY = event.touches[0]?.clientY;
              if (startY !== null && currentY !== undefined && currentY - startY > 4) {
                nearEnd.current = false;
              }
            },
            onTouchEnd: () => {
              touchStartY.current = null;
            },
            onTouchCancel: () => {
              touchStartY.current = null;
            },
            onScroll: (event) => {
              const node = event.currentTarget;
              const nextDivided = node.scrollTop > 2;
              setHeaderDivided((prev) => (prev === nextDivided ? prev : nextDivided));
              if (programmaticScroll.current) {
                lastScrollTop.current = node.scrollTop;
                return;
              }
              const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
              const scrolledUp = node.scrollTop < lastScrollTop.current - 2;
              lastScrollTop.current = node.scrollTop;
              if (distance < 48) {
                nearEnd.current = true;
              } else if (scrolledUp) {
                nearEnd.current = false;
              }
              const nextDown = distance > 120;
              setShowScrollDown((prev) => (prev === nextDown ? prev : nextDown));
            },
          }}
        >
          {/* Pinned to the bottom when active, centred when loading/empty/unavailable. */}
          <div className="flex min-h-full flex-col gap-4">
            <div className={isThreadLoading || isWelcome || isUnavailable ? 'my-auto' : 'mt-auto'}>{thread}</div>

            {/* A sent-but-unanswered message stands in as the visitor's own bubble; only an
                unconfirmed outcome adds a calm tinted recovery card underneath it. */}
            {state.pending && (
              <div className="flex flex-col gap-2">
                <ChatBubble
                  own
                  attachment={
                    Boolean(state.pendingImages.length) &&
                    !state.pending.message.trim() &&
                    hasPreviewImages(state.pendingImages)
                  }
                >
                  {state.pendingImages.length > 0 ? (
                    state.pending.message.trim() ? (
                      <div className="flex flex-col gap-2">
                        <MessageImageGrid images={state.pendingImages} insideBubble onPreview={openLightbox} />
                        <span>{state.pending.message}</span>
                      </div>
                    ) : (
                      <MessageImageGrid images={state.pendingImages} insideBubble={false} onPreview={openLightbox} />
                    )
                  ) : state.pending.imageCount ? (
                    state.pending.message.trim() ? (
                      <div className="flex flex-col gap-2">
                        <span className="inline-flex max-w-full items-center gap-1.5 rounded-sm bg-surface-container-low px-2.5 py-1 text-label-m text-on-surface-variant tabular-nums forced-boundary">
                          <MdImage size={ICON.dense} aria-hidden="true" className="shrink-0" />
                          <span className="truncate">已附带 {state.pending.imageCount} 张图片</span>
                        </span>
                        <span>{state.pending.message}</span>
                      </div>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-label-m tabular-nums">
                        <MdImage size={ICON.dense} aria-hidden="true" className="shrink-0" />
                        <span>已附带 {state.pending.imageCount} 张图片</span>
                      </span>
                    )
                  ) : state.pending.message.trim() ? (
                    state.pending.message
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-label-m">
                      <MdImage size={ICON.dense} aria-hidden="true" className="shrink-0" />
                      <span>已附带图片</span>
                    </span>
                  )}
                </ChatBubble>
                {!state.busy && (
                  <div className="ml-auto flex max-w-full flex-col items-end gap-2 rounded-md bg-warning-container p-3 text-on-warning-container forced-boundary">
                    <p className="text-end text-body-s">
                      {pendingLostImages
                        ? '刷新页面后原图片附件已无法重发，请先核对记录，或保留草稿后重新添加图片'
                        : '此条消息的执行状态尚未确认，草稿已保留'}
                    </p>
                    <div className="flex flex-wrap justify-end gap-1.5">
                      <Button variant="on-container" size="xs" onClick={() => void session.restore()}>
                        核对记录
                      </Button>
                      <Button
                        variant="on-container"
                        size="xs"
                        onClick={async () => {
                          if (
                            (await confirm({
                              title: '确认保留草稿',
                              message: '确定要放弃等待确认并保留草稿吗？之前已发送的请求不会重复提交。',
                              tone: 'filled',
                            })) &&
                            current()
                          )
                            session.discardPending();
                        }}
                      >
                        保留草稿
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Live streaming turn in server emission order: context compaction, thinking, text,
                tool blocks, and in-turn client receipts interleaved inside the conversation. */}
            {(state.compacting || state.live.length > 0 || state.streaming || liveVisibleReceipts.length > 0) && (
              <div role="group" aria-label="彩彩 AI 正在回复" className="flex flex-col gap-2.5">
                <AssistantEyebrow />
                {state.compacting && (
                  <div className="flex">
                    <div className="inline-flex min-h-8 max-w-full items-center gap-2 rounded-full bg-surface-container-high px-3 py-1 text-label-m text-on-surface tabular-nums forced-boundary">
                      <Spinner size="sm" tone="primary" />
                      <span className="min-w-0 truncate">{compactingStatusText(state.compacting)}</span>
                    </div>
                  </div>
                )}
                {state.live.length > 0 ? (
                  state.live.map((block, index) => {
                    const isTail = index === state.live.length - 1;
                    if (block.type === 'thinking') {
                      return (
                        <ThinkingBlock
                          key={`thinking-${block.id}`}
                          text={block.text}
                          isActive={isStreamingTurn && isTail}
                          paused={!isOpen}
                        />
                      );
                    }
                    if (block.type === 'text') {
                      return (
                        <StreamingMarkdown
                          key={`text-${index}`}
                          content={block.text}
                          active={isStreamingTurn && isTail}
                        />
                      );
                    }
                    return (
                      <div key={`tool-${block.tool.id}`} className="flex">
                        <LiveToolRow
                          tool={block.tool}
                          running={isStreamingTurn}
                          pending={Boolean(state.task?.pending_id)}
                        />
                      </div>
                    );
                  })
                ) : state.streaming ? (
                  <StreamingMarkdown content={state.streaming} active={isStreamingTurn} />
                ) : null}
                {liveVisibleReceipts.length > 0 ? <MessageReceiptList receipts={liveVisibleReceipts} /> : null}
              </div>
            )}

            {/* Action confirmation card for write operations awaiting visitor approval. */}
            {state.task?.pending_id && (
              <Card variant="filled" padding="md">
                <div className="flex items-start gap-2.5">
                  <MdVerifiedUser size={ICON.control} aria-hidden="true" className="mt-0.5 shrink-0 text-primary-ink" />
                  <div className="min-w-0 flex-1">
                    <p className="text-title-s text-on-surface">确认执行操作</p>
                    <p className="mt-0.5 text-body-s text-on-surface-variant">
                      {state.task.actions.some((action) => !actionSupported(action))
                        ? '以下操作暂不支持自动执行，请取消后前往对应页面手动完成'
                        : '以下站内操作需要你确认后才会继续'}
                    </p>
                  </div>
                </div>
                <ul className="mt-3 list-disc space-y-1.5 rounded-sm bg-surface-container-low py-2.5 pr-3 pl-7 text-body-m text-on-surface forced-boundary">
                  {state.task.actions.map((action, index) => (
                    <li key={action.call_id || index} className="wrap-anywhere">
                      {actionLabel(action, folderName)}
                    </li>
                  ))}
                </ul>
                <div className="mt-4 flex flex-wrap justify-end gap-2">
                  <Button variant="text" disabled={state.busy} onClick={() => void session.decide('reject')}>
                    取消
                  </Button>
                  <Button
                    variant="filled"
                    loading={state.busy}
                    disabled={state.task.actions.some((action) => !actionSupported(action))}
                    onClick={() => void session.decide('confirm')}
                  >
                    确认执行
                  </Button>
                </div>
              </Card>
            )}

            {/* Paused or reloaded unfinished turn resume strip. */}
            {state.task && !state.task.pending_id && !state.busy && (
              <div className="flex items-center justify-between gap-3 rounded-md bg-secondary-container px-3.5 py-2.5 text-on-secondary-container forced-boundary">
                <span className="min-w-0 text-body-s">上次任务尚未完成，可核对最新进度</span>
                <Button variant="on-container" size="xs" className="shrink-0" onClick={() => void session.resume()}>
                  核对任务
                </Button>
              </div>
            )}

            {/* Inline error banner. */}
            {state.error && (
              <div className="rounded-md bg-surface-container px-3.5 py-2.5 forced-boundary">
                <ErrorRetry
                  size="inline"
                  title="彩彩 AI 操作未完成"
                  message={state.error}
                  onRetry={!state.available && !state.busy ? () => void session.restore() : undefined}
                />
              </div>
            )}
          </div>
        </ScrollArea>

        {/* Centered floating return-to-bottom pill matching `/messages/Thread.tsx`, clear of bubbles. */}
        <div
          className={cn(
            'pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center transition-[opacity,translate] spring-fast-effects',
            showScrollDown ? 'translate-y-0 opacity-100' : 'translate-y-1 opacity-0 no-motion:translate-y-0',
          )}
          inert={!showScrollDown}
          aria-hidden={!showScrollDown}
        >
          <Button
            variant="tonal"
            size="xs"
            icon={<MdArrowDownward />}
            onClick={scrollToBottom}
            className={cn('shadow-e2', showScrollDown ? 'pointer-events-auto' : 'pointer-events-none')}
          >
            {isStreamingTurn ? '查看最新回复' : '回到底部'}
          </Button>
        </div>
      </div>

      {/* Composer dock modeled after `/messages` (`Conversation.tsx` + `ChatComposer.tsx`):
          collapsible image thumbnail strip, 48dp segmented row with tonal image picker, filled
          `.m3-field` multiline box, and 48dp filled send action. Status strip collapses when idle. */}
      <div
        data-no-sheet-drag=""
        className={cn('shrink-0 border-t border-outline-variant', desktop ? 'px-4 pt-3 pb-0' : 'px-3 pt-2.5 pb-0')}
      >
        {/* Persistent polite live region for assistive technology even while the visual banner collapses. */}
        <span className="sr-only" role="status" aria-live="polite">
          {liveStatusText || (quotaExhausted ? '当前额度已用完' : '')}
        </span>

        <Collapse open={hasStatusStrip}>
          <div className="pb-2">
            {isLiveStatus ? (
              <div className="flex items-center gap-2 rounded-sm bg-surface-container px-3 py-1.5 forced-boundary">
                <LoadingIndicator
                  size="xs"
                  variant="default"
                  tone="primary"
                  decorative
                  paused={!isOpen}
                  className="size-4.5"
                />
                <span className="min-w-0 flex-1 truncate text-body-s tabular-nums text-shimmer">{liveStatusText}</span>
              </div>
            ) : quotaExhausted ? (
              <div className="flex items-center justify-between gap-2 rounded-sm bg-warning-container px-3 py-1.5 text-on-warning-container forced-boundary">
                <span className="min-w-0 truncate text-body-s">当前额度已用完</span>
                <Button
                  variant="on-container"
                  size="xs"
                  disabled={exchangeBusy}
                  onClick={openExchange}
                  className="shrink-0"
                >
                  兑换额度
                </Button>
              </div>
            ) : liveStatusText ? (
              <p className="truncate px-1 text-body-s text-on-surface-variant">{liveStatusText}</p>
            ) : null}
          </div>
        </Collapse>

        <Collapse open={hasAttachmentStrip}>
          <div className="flex flex-wrap items-center gap-2 pt-2 pr-2 pb-2.5" aria-label="已添加的图片">
            {state.attachments.map((item, idx) => (
              <div key={item.id} className="relative size-14 shrink-0">
                <button
                  type="button"
                  onClick={() => openLightbox(attachmentSlides, idx)}
                  aria-label={`预览图片 ${idx + 1}：${item.name}`}
                  data-ripple="inner"
                  className={cn(
                    'state-layer block size-14 overflow-hidden rounded-sm bg-surface-container-highest forced-boundary',
                    'cursor-pointer select-none touch-manipulation focus-visible:outline-hidden focus-visible:ring-2 focus-ring',
                  )}
                >
                  <span data-ripple-host="" aria-hidden="true" />
                  {/* eslint-disable-next-line @next/next/no-img-element -- local ephemeral blob: preview URL */}
                  <img src={item.previewUrl} alt={item.name} className="size-full object-cover" />
                </button>
                <button
                  type="button"
                  onClick={() => session.removeAttachment(item.id)}
                  onPointerDown={(event) => event.preventDefault()}
                  disabled={state.busy || Boolean(state.pending)}
                  aria-label={`移除图片 ${idx + 1}`}
                  data-ripple="inner"
                  className={cn(
                    'touch-target absolute -top-2 -right-2 z-10 inline-flex size-6 items-center justify-center rounded-full',
                    'bg-inverse-surface text-inverse-on-surface forced-boundary',
                    'select-none touch-manipulation transition-[background-color,color] spring-fast-effects',
                    'focus-visible:outline-hidden focus-visible:ring-2 focus-ring',
                    state.busy || Boolean(state.pending)
                      ? 'cursor-not-allowed disabled-content'
                      : 'state-layer cursor-pointer',
                  )}
                >
                  <span data-ripple-host="" aria-hidden="true" />
                  <MdClose size={ICON.dense} aria-hidden="true" />
                </button>
              </div>
            ))}
            {Array.from({ length: compressingCount }).map((_, idx) => (
              <div
                key={`compressing-${idx}`}
                className="inline-flex size-14 shrink-0 items-center justify-center rounded-sm bg-surface-container-highest forced-boundary"
              >
                <Spinner size="sm" tone="primary" label="正在压缩图片" />
              </div>
            ))}
            {canAttachImages && attachmentSlotsUsed < MAX_CHAT_IMAGES && (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                onPointerDown={(event) => event.preventDefault()}
                aria-label="继续添加图片"
                data-ripple="inner"
                className={cn(
                  'state-layer inline-flex size-14 shrink-0 items-center justify-center rounded-sm',
                  'border border-dashed border-outline-variant bg-surface-container text-on-surface-variant',
                  'cursor-pointer select-none touch-manipulation transition-[background-color,color] spring-fast-effects',
                  'focus-visible:outline-hidden focus-visible:ring-2 focus-ring',
                )}
              >
                <span data-ripple-host="" aria-hidden="true" />
                <MdAdd size={ICON.control} aria-hidden="true" />
              </button>
            )}
            <span className="ml-auto self-end text-label-s tabular-nums text-on-surface-variant">
              {compressingCount > 0 ? '正在压缩…' : `${state.attachments.length} / ${MAX_CHAT_IMAGES}`}
            </span>
          </div>
        </Collapse>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif"
          multiple
          tabIndex={-1}
          aria-hidden="true"
          className="sr-only"
          onChange={(event) => {
            const selected = Array.from(event.target.files ?? []);
            event.target.value = '';
            if (selected.length) void addImageFiles(selected);
          }}
        />

        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (canSubmit && current()) {
              nearEnd.current = true;
              setShowScrollDown(false);
              void session.send();
            }
          }}
          className="flex shrink-0 items-end gap-2 [--touch-floor:48px]"
        >
          <IconButton
            onClick={() => fileInputRef.current?.click()}
            /* Keep focus on the field on pointer tap so mobile keyboards do not flicker. */
            onPointerDown={(event) => event.preventDefault()}
            aria-label={attachmentSlotsUsed >= MAX_CHAT_IMAGES ? `已达到最多 ${MAX_CHAT_IMAGES} 张图片` : '添加图片'}
            tooltip={
              attachmentSlotsUsed >= MAX_CHAT_IMAGES
                ? `单次最多添加 ${MAX_CHAT_IMAGES} 张图片`
                : '添加图片（支持粘贴或拖入）'
            }
            size="md"
            shape="square"
            variant="tonal"
            disabled={!canAttachImages || attachmentSlotsUsed >= MAX_CHAT_IMAGES}
            className="touch-size rounded-l-lg rounded-r-xs"
            icon={<MdAddPhotoAlternate />}
          />
          <Textarea
            ref={composer}
            size="sm"
            rows={1}
            enterKeyHint="send"
            aria-label="输入消息"
            placeholder={
              !state.available
                ? '彩彩 AI 暂不可用'
                : quotaExhausted
                  ? '额度已用完，请先兑换…'
                  : desktop
                    ? '输入问题、站内指令，或粘贴图片…'
                    : '输入消息或添加图片…'
            }
            maxLength={MAX_MESSAGE}
            value={text}
            disabled={!state.available}
            readOnly={state.busy || Boolean(state.pending)}
            data-autofocus={desktop && finePointer ? '' : undefined}
            fieldClassName="min-w-0 flex-1"
            className="min-h-12 max-h-40 resize-none overflow-y-auto wrap-anywhere [field-sizing:content]"
            onChange={(event) => session.setDraft(event.target.value)}
            onKeyDown={handleComposerKeyDown}
            onPaste={handleComposerPaste}
          />
          {canStop ? (
            <IconButton
              key="stop"
              type="button"
              variant="filled"
              size="md"
              shape="square"
              className="touch-size rounded-r-lg rounded-l-xs"
              /* Pressing it must not take focus from the field — that closes a phone's keyboard. */
              onPointerDown={(event) => event.preventDefault()}
              loading={state.cancelling}
              disabled={state.cancelling}
              onClick={() => void session.cancel()}
              aria-label="停止生成"
              tooltip="停止生成"
              icon={<MdStop />}
            />
          ) : (
            <IconButton
              key="send"
              type="submit"
              variant="filled"
              size="md"
              shape="square"
              className="touch-size rounded-r-lg rounded-l-xs"
              /* Pressing it must not take focus from the field — that closes a phone's keyboard. */
              onPointerDown={(event) => event.preventDefault()}
              loading={submittingPending}
              disabled={!submittingPending && !canSubmit}
              aria-label={state.pending ? '重试发送' : '发送'}
              icon={state.pending ? <MdRefresh /> : <MdSend />}
            />
          )}
        </form>

        {showFooterHint && (
          <div className="mt-1.5 flex items-center justify-between gap-2 px-1 text-label-s text-on-surface-variant">
            {desktop && state.available ? (
              <span className="truncate">Enter 发送，Shift+Enter 换行 · 支持粘贴图片</span>
            ) : (
              <span />
            )}
            {showCounter && (
              <span
                className={cn(
                  'shrink-0 tabular-nums',
                  text.length >= MAX_MESSAGE ? 'text-error' : 'text-on-surface-variant',
                )}
              >
                {text.length} / {MAX_MESSAGE}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <>
      {desktop ? (
        <SidePanel
          isOpen={isOpen}
          onClose={close}
          aria-label="彩彩 AI"
          hideCloseButton
          bodyClassName={styles.sideBody}
          bodyScrollable={false}
        >
          {content}
        </SidePanel>
      ) : (
        <Sheet
          isOpen={isOpen}
          onClose={close}
          aria-label="彩彩 AI"
          className={styles.sheet}
          bodyClassName={styles.sheetBody}
          bodyScrollable={false}
        >
          {content}
        </Sheet>
      )}
      {lightbox && <PicLightbox open close={() => setLightbox(null)} slides={lightbox.slides} index={lightbox.index} />}
      {quota.data && (
        <QuotaExchangeDialog
          isOpen={exchangeOpen}
          onClose={() => {
            if (!exchangeLock.current) setExchangeOpen(false);
          }}
          quota={quota.data}
          pending={pendingExchange}
          coins={exchangeCoinsInput}
          onCoinsChange={setExchangeCoinsInput}
          busy={exchangeBusy}
          error={exchangeError}
          onSubmit={() => void submitExchange()}
        />
      )}
      {confirmDialog}
    </>
  );
}

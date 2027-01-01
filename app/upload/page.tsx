'use client';

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { MdBrokenImage, MdCheck, MdClose, MdCloudUpload, MdKey, MdOpenInNew, MdSettings } from 'react-icons/md';
import Button from '@/components/Button';
import ButtonLink from '@/components/ButtonLink';
import Collapse from '@/components/Collapse';
import { useConfirm } from '@/components/ConfirmDialog';
import DropZone from '@/components/DropZone';
import EmptyState from '@/components/EmptyState';
import IconButton from '@/components/IconButton';
import { Field, Input, Textarea } from '@/components/Input';
import PageHeader from '@/components/PageHeader';
import ProgressBar from '@/components/ProgressBar';
import Radio from '@/components/Radio';
import SignInRequired from '@/components/SignInRequired';
import { MediaLoadingPlaceholder, PageLoadingIndicator } from '@/components/LoadingIndicator';
import TagComboField, { type TagComboFieldHandle, usePickedTagCategories } from '@/components/groups/TagComboField';
import TagWell, { TagChipRow } from '@/components/groups/TagWell';
import { useTagLabels } from '@/components/subscriptions/useTagNames';
import { settingsHref } from '@/app/settings/tabs';
import {
  MIN_UPLOAD_TAGS,
  RATING_TAGS,
  UPLOAD_ACCEPT,
  UPLOAD_MAX_BYTES,
  UPLOAD_TYPES,
  isUploadRating,
  type RatingTag,
} from '@/lib/api/upload';
import { MOTION_SPEED_SCALE } from '@/lib/appearance';
import { getAppScroller } from '@/lib/appScroller';
import { apiKeyPrompt, derpiCredential } from '@/lib/derpiCredential';
import { readToken, useSession } from '@/lib/hooks';
import { ICON } from '@/lib/icons';
import { readKeyboardViewport } from '@/lib/keyboardInset';
import { scrollAppToElement, scrollAppToTop } from '@/lib/scrollTo';
import { tagCategory } from '@/lib/tagCategories';
import { artistTag, isArtistTag } from '@/lib/tagInput';
import { peekTagGlossary } from '@/lib/tagTranslations';
import { UPLOAD_MAX_TAG_INPUT, uploadDescriptionProblem, uploadSourceUrl, uploadTagInput } from '@/lib/uploadLimits';
import { cn } from '@/lib/utils';
import SizeSwap from './SizeSwap';
import UploadAutoTags from './UploadAutoTags';
import {
  attachUploadScreen,
  cancelUpload,
  clearOutcome,
  readUploadDraft,
  resetUpload,
  startUpload,
  updateDraft,
  useUpload,
  type UploadDraft,
  type UploadJob,
  type UploadOutcome,
} from './uploadStore';

const DERPI_RULES = 'https://derpibooru.org/pages/rules';
/** Derpibooru's own search for the signed-in account's uploads. */
const DERPI_MY_UPLOADS = 'https://derpibooru.org/search?q=my%3Auploads';
/** How long a picked file may take to report its size before the zone says it is reading it. */
const READING_GRACE_MS = 200;
/** The longest wait for that size; past it the preview shows without a reserved box. */
const MEASURE_TIMEOUT_MS = 4000;
/**
 * The longest a landing result waits for the page to glide back to its top: the glide's own
 * band tops out at 1100ms at the default speed (`lib/scrollTo.ts`), and a wall-clock bound on a
 * motion takes the slowest speed's scale.
 */
const LANDING_GLIDE_CAP_MS = 1100 * MOTION_SPEED_SCALE.slow + 200;

type Errors = Partial<Record<'file' | 'rating' | 'tags' | 'source' | 'description', string>>;

interface MediaSize {
  width: number;
  height: number;
}

/** A picked file as the zone shows it: its address, and its own size once read (`null`: unreadable). */
interface Preview {
  file: File;
  url: string;
  size: MediaSize | null;
}

type NoticeOutcome = Exclude<UploadOutcome, { kind: 'uploaded' }>;

function megabytes(bytes: number): string {
  return (bytes / 1024 / 1024).toFixed(2);
}

function fileProblem(file: File): string | null {
  if (!(UPLOAD_TYPES as readonly string[]).includes(file.type)) {
    return '不支持此文件格式，请选择 PNG / JPG / GIF / WebP 图片或 WebM / MP4 视频';
  }
  if (file.size > UPLOAD_MAX_BYTES) return `文件为 ${megabytes(file.size)} MB，超过 50 MB 的上限`;
  return null;
}

/** A source is optional; when supplied it must be a complete web URL without credentials. */
function sourceProblem(value: string): string | null {
  const text = value.trim();
  if (!text || uploadSourceUrl(text)) return null;
  try {
    const url = new URL(text);
    if (url.username || url.password) return '来源链接不能包含用户名或密码';
  } catch {
    /* Not a URL at all. */
  }
  return '请输入以 http:// 或 https:// 开头的完整链接';
}

function validate(draft: UploadDraft): Errors {
  const errors: Errors = {};
  if (!draft.file) errors.file = '请先选择要发布的图片或视频';
  else {
    const problem = fileProblem(draft.file);
    if (problem) errors.file = problem;
  }
  if (!draft.rating) errors.rating = '请选择一个分级';
  const count = draft.tags.length + (draft.rating ? 1 : 0);
  if (count < MIN_UPLOAD_TAGS) {
    errors.tags = `至少需要 ${MIN_UPLOAD_TAGS} 个标签（含分级），还差 ${MIN_UPLOAD_TAGS - count} 个`;
  } else if (uploadTagInput(draft.rating, draft.tags).length > UPLOAD_MAX_TAG_INPUT) {
    errors.tags = `标签总长度超过 ${UPLOAD_MAX_TAG_INPUT} 个字符，请删减部分标签`;
  }
  const source = sourceProblem(draft.source);
  if (source) errors.source = source;
  const description = uploadDescriptionProblem(draft.description);
  if (description) errors.description = description;
  return errors;
}

/**
 * A picked file's own size, read before its preview is shown, so the zone opens once, to the box
 * the preview fills (M1-025) — it opened to a 0px image, then again to the decoded one. `null`
 * when the browser cannot read the file; the preview then says so rather than showing a broken
 * picture.
 */
function measureMedia(file: File, url: string): Promise<MediaSize | null> {
  return new Promise((resolve) => {
    let settled = false;
    let release = () => {};
    const timer = window.setTimeout(() => finish(null), MEASURE_TIMEOUT_MS);
    function finish(size: MediaSize | null) {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      release();
      resolve(size);
    }
    if (file.type.startsWith('video/')) {
      const video = document.createElement('video');
      video.preload = 'metadata';
      video.muted = true;
      video.playsInline = true;
      release = () => {
        video.removeAttribute('src');
        video.load();
      };
      video.onloadedmetadata = () =>
        finish(
          video.videoWidth > 0 && video.videoHeight > 0 ? { width: video.videoWidth, height: video.videoHeight } : null,
        );
      video.onerror = () => finish(null);
      video.src = url;
      return;
    }
    const image = new Image();
    image.src = url;
    /* `decode`, not `load`: the preview then paints whole in the frame its box opens. */
    image.decode().then(
      () => finish(image.naturalWidth > 0 ? { width: image.naturalWidth, height: image.naturalHeight } : null),
      () => finish(null),
    );
  });
}

function UploadSkeleton() {
  return <PageLoadingIndicator size="page" holdFooter delay={160} label="正在加载发布页…" />;
}

/** One draft, two views. Keep original keys for automatic-tag undo, but resolve bare artist
 * matches the same way for display, removal, validation and the snapshot being confirmed. */
function useUploadTags({ tags, autoTags }: UploadDraft, picked: Record<string, string>, enabled: boolean) {
  const missing = enabled ? tags.filter((tag) => !Object.hasOwn(picked, tag) && !tagCategory(null, tag).hue) : [];
  const { categoryOf } = useTagLabels(missing);
  const categories = { ...picked };
  for (const tag of missing) {
    const category = categoryOf(tag);
    if (category) categories[tag] = category;
  }
  const canonical = (tag: string) => (isArtistTag(tag, categories[tag]) ? artistTag(tag) : tag);
  // Both fields can commit before the next render. Include previously cached matches for
  // those new names without waiting for a request or guessing from a prefixed namesake.
  const fromInput = (names: string[]) => {
    const cached = peekTagGlossary(names).categories;
    return names.map((name) => {
      const category = categories[name] ?? cached[name] ?? categoryOf(name);
      return isArtistTag(name, category) ? artistTag(name) : name;
    });
  };

  // A model can return the bare name of an artist the user already removed. The match
  // may only become known after the glossary batch, so compare identities here too.
  const ignored = new Set<string>();
  let result = autoTags;
  if (autoTags?.phase === 'applied') {
    const manual = new Set([...autoTags.manualTags].map(canonical));
    const additions = new Set<string>();
    for (const tag of autoTags.tags) {
      const key = canonical(tag);
      if (manual.has(key)) ignored.add(tag);
      else additions.add(key);
    }
    result =
      additions.size || autoTags.rating
        ? { ...autoTags, tags: [...additions] }
        : { phase: 'unchanged', firstFrameOnly: autoTags.firstFrameOnly };
  }
  const resolve = (items: readonly string[]) => [...new Set(items.filter((tag) => !ignored.has(tag)).map(canonical))];
  const artists: string[] = [];
  const buckets: string[][] = [];
  const resolved = resolve(tags);
  for (const tag of resolved) {
    if (isArtistTag(tag)) {
      artists.push(tag);
      continue;
    }
    const { order } = tagCategory(categories[tag], tag);
    (buckets[order] ??= []).push(tag);
  }
  return { artists, regular: buckets.flat(), categories, resolved, canonical, fromInput, resolve, result };
}

/** An automatic credit can push an active tag lookup under the keyboard. Compensate only
 * for growth at the viewport edge, on the row’s own height clock, before the list detaches. */
function watchArtistField(surface: HTMLDivElement | null) {
  if (!surface) return;
  const form = surface.closest('form');
  let height = surface.offsetHeight;
  const observer = new ResizeObserver(([entry]) => {
    const growth = entry.contentRect.height - height;
    height = entry.contentRect.height;
    const input = document.activeElement;
    if (growth <= 0 || !(input instanceof HTMLInputElement) || !form?.contains(input) || surface.contains(input))
      return;
    const scroller = getAppScroller();
    if (!scroller) return;
    const view = scroller.getBoundingClientRect();
    const bottom = Math.min(view.bottom, window.innerHeight - readKeyboardViewport().inset);
    const box = input.getBoundingClientRect();
    if (box.bottom <= bottom || box.top - growth >= bottom) return;
    scrollAppToElement(input, { scroller, offset: bottom - view.top - box.height - 4, smooth: false });
  });
  observer.observe(surface);
  return () => observer.disconnect();
}

/**
 * What the file looks like once picked — the picture, or the video with its own controls — in a
 * box reserved from the file's own size: as wide as the zone, the file and the height cap each
 * allow (50% of the window for a picture, 40% for a video, whose controls need the room), which is
 * exactly where the media used to settle after it had loaded. `preview` is `null` while the file is
 * still being read.
 */
function FilePreview({
  file,
  preview,
  disabled,
  dragging = false,
  onRemove,
}: {
  file: File;
  preview: Preview | null;
  disabled: boolean;
  dragging?: boolean;
  onRemove: () => void;
}) {
  const [failedVideoUrl, setFailedVideoUrl] = useState<string | null>(null);
  const video = file.type.startsWith('video/');
  const isWebm = file.type === 'video/webm' || /\.webm$/i.test(file.name);
  const videoUnplayable = Boolean(preview && video && failedVideoUrl === preview.url);
  const size = preview?.size ?? null;
  const box =
    size && !videoUnplayable
      ? {
          aspectRatio: `${size.width} / ${size.height}`,
          width: `min(100%, ${size.width}px, calc(${video ? 40 : 50}vh * ${size.width / size.height}))`,
        }
      : undefined;
  let media: ReactNode;
  if (preview === null) {
    media = (
      <MediaLoadingPlaceholder
        variant="contained"
        size="md"
        className="relative h-48 w-64 max-w-full rounded-md bg-surface-container-highest"
      />
    );
  } else if (video && videoUnplayable) {
    media = (
      <div className="flex h-48 w-72 max-w-full flex-col items-center justify-center gap-1.5 rounded-md bg-surface-container-highest px-4 text-center text-on-surface-variant forced-boundary">
        <MdBrokenImage size={ICON.large} aria-hidden="true" />
        <p className="text-body-m text-on-surface">
          {isWebm ? '当前浏览器不支持预览 WebM 视频' : '当前浏览器无法预览此视频'}
        </p>
        <p className="text-body-s">仍可正常上传并发布</p>
      </div>
    );
  } else if (video) {
    /* The video takes its own pointer events back from the zone (whose target lies behind the
       content): its controls play, pause and seek, and never open the picker (R7-007). */
    media = (
      <video
        src={preview.url}
        controls
        playsInline
        preload="metadata"
        onError={() => setFailedVideoUrl(preview.url)}
        className={cn('pointer-events-auto rounded-md', size ? 'block size-full' : 'max-h-[40vh] max-w-full')}
      />
    );
  } else if (size) {
    media = (
      // eslint-disable-next-line @next/next/no-img-element -- a local blob preview
      <img src={preview.url} alt="已选择的作品预览" className="block size-full rounded-md object-contain" />
    );
  } else {
    media = (
      <div className="flex h-48 w-64 max-w-full flex-col items-center justify-center gap-2 rounded-md bg-surface-container-highest px-4 text-on-surface-variant forced-boundary">
        <MdBrokenImage size={ICON.large} aria-hidden="true" />
        <p className="text-body-s">无法预览此文件</p>
      </div>
    );
  }
  return (
    <div className="flex w-full flex-col items-center gap-3">
      <div className="relative max-w-full" style={box}>
        {media}
        {/* A real control beside the zone's own target, not inside it (R1-023, R11-022). */}
        <IconButton
          size="sm"
          variant="danger"
          dismiss
          disabled={disabled}
          aria-label="移除文件"
          icon={<MdClose />}
          onClick={onRemove}
          className="absolute -right-3 -top-3"
        />
      </div>
      <p className={cn('max-w-full text-body-s tabular-nums', !dragging && 'text-on-surface-variant')}>
        <span className="break-all">{file.name || '未命名文件'}</span> · {megabytes(file.size)} MB
        <span className="block">{video && !videoUnplayable ? '点击视频以外区域更换文件' : '点击此区域更换文件'}</span>
      </p>
    </div>
  );
}

/**
 * The last attempt's outcome, said under the form (field complaints are on their fields). `live`
 * while it is the current outcome — a new one mounts a new alert, which is what makes it heard —
 * and quiet while its row closes.
 */
function OutcomeNotice({ outcome, live }: { outcome: NoticeOutcome; live: boolean }) {
  if (outcome.kind === 'unconfirmed') {
    return (
      <div
        role={live ? 'alert' : undefined}
        className="rounded-md bg-warning-container p-4 text-body-m text-on-warning-container"
      >
        <p>{outcome.message}</p>
        <a
          href={DERPI_MY_UPLOADS}
          target="_blank"
          rel="noopener noreferrer"
          className="touch-target mt-2 inline-flex items-center gap-1 rounded-xs text-label-l underline underline-offset-2 focus-visible:outline-hidden focus-visible:ring-2 focus-ring"
        >
          在 Derpibooru 查看我的上传
          <MdOpenInNew size={ICON.dense} aria-hidden="true" />
        </a>
      </div>
    );
  }
  return (
    <p
      role={live ? 'alert' : undefined}
      className="rounded-md bg-error-container p-4 text-body-m text-on-error-container"
    >
      {outcome.message}
    </p>
  );
}

/** The upload's progress, as its row shows it (the sentence itself is announced by the page). */
function ProgressRow({ job, onCancel }: { job: UploadJob; onCancel: () => void }) {
  const staging = job.phase === 'staging';
  return (
    <div className="space-y-2">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <p aria-hidden="true" className="text-body-m text-on-surface-variant">
          {staging ? '正在上传文件' : '正在提交到 Derpibooru…'}
          {staging && job.progress !== null && (
            <span className="ml-2 tabular-nums">{Math.round(job.progress * 100)}%</span>
          )}
        </p>
        {staging && (
          <Button type="button" variant="text" size="xs" onClick={onCancel}>
            取消上传
          </Button>
        )}
      </div>
      <ProgressBar
        value={staging && job.progress !== null ? job.progress * 100 : undefined}
        label={staging ? '文件上传进度' : '正在提交到 Derpibooru'}
      />
    </div>
  );
}

/**
 * 发布图片 — the file is staged on PicPony with its progress shown, then published by URL
 * through the confirmed Derpibooru account on the server. Everything the form
 * asks is said on the field it belongs to; the four content ratings are one required choice;
 * three tags are the floor, the rating counted, as the original page warned.
 *
 * The draft and an upload in flight outlive the screen (`uploadStore.ts`): leaving keeps both,
 * an upload that lands while the screen is closed says so in a toast, and a reload or a closed
 * tab asks first — anywhere while an upload is in flight, here while the draft holds anything.
 *
 * **Nothing on it jumps** (M1-025, M1-026). The drop zone opens to a picked file's preview in one
 * move, the box reserved from the file's own size (`SizeSwap`); the progress row and the outcome
 * notice open and close by their own height; and a published result does not replace the form
 * under the reader's eyes — the page glides back to its top, and the form gives way to the result
 * there, the box closing to its size — rather than clamping the reader from the submit button to
 * the top in a frame.
 */
export default function UploadPage() {
  const session = useSession();
  /* Local input, validation and the measured preview belong to the same owner as the store. */
  return <UploadScreen key={session.token} {...session} />;
}

function UploadScreen({ user, token, ready }: ReturnType<typeof useSession>) {
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();
  const { draft, job } = useUpload(token);
  const credential = derpiCredential(user);
  const prompt = apiKeyPrompt(
    user?.upstream_credential_status,
    '发布作品需绑定 Derpibooru API Key，作品将通过对应账号发布',
  );

  const [errors, setErrors] = useState<Errors>({});
  const [seenOutcome, setSeenOutcome] = useState<UploadOutcome | null>(null);
  const zoneRef = useRef<HTMLDivElement>(null);
  const ratingRef = useRef<HTMLFieldSetElement>(null);
  const artistField = useRef<TagComboFieldHandle>(null);
  const tagField = useRef<TagComboFieldHandle>(null);
  const picked = usePickedTagCategories();
  const sourceRef = useRef<HTMLInputElement>(null);
  const descriptionRef = useRef<HTMLTextAreaElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const doneRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => attachUploadScreen(), []);

  const outcome = job?.outcome ?? null;
  const busy = job?.phase === 'staging' || job?.phase === 'submitting';
  const tagging = draft.autoTags?.phase === 'pending';
  /* Applying or undoing suggestions edits the same fields as the manual controls. */
  const applied = draft.autoTags?.phase === 'applied';
  const [hadSuggestions, setHadSuggestions] = useState(applied);
  if (hadSuggestions !== applied) {
    setHadSuggestions(applied);
    setErrors((previous) => ({ ...previous, rating: draft.rating ? undefined : previous.rating, tags: undefined }));
  }
  /* A refusal's per-field complaints land on their fields, once per outcome; editing a field
     clears its own. During render, the documented pattern for state that follows a value. */
  if (outcome !== seenOutcome) {
    setSeenOutcome(outcome);
    if (outcome?.kind === 'rejected') {
      setErrors((previous) => ({
        ...previous,
        file: outcome.fields.image ?? previous.file,
        tags: outcome.fields.tags ?? previous.tags,
        source: outcome.fields.source ?? previous.source,
        description: outcome.fields.description ?? previous.description,
      }));
    }
  }

  /* **A result lands in two steps.** The store lets the draft go the moment Derpibooru answers;
     the form keeps showing it — its fields still unavailable and the button still busy, so focus
     stays on it — while the page glides back to its top, and only then gives way to the result.
     A result already there when the screen mounts (it landed while the screen was closed) is
     simply shown. */
  const uploaded = outcome?.kind === 'uploaded' ? outcome.imageId : null;
  const [landed, setLanded] = useState(uploaded !== null);
  const [seenUploaded, setSeenUploaded] = useState(uploaded);
  if (uploaded !== seenUploaded) {
    setSeenUploaded(uploaded);
    if (uploaded === null) setLanded(false);
  }
  const landing = uploaded !== null && !landed;
  const showResult = uploaded !== null && landed;
  /* The draft the form shows: the store's, but the submitted one while its result lands. */
  const [heldDraft, setHeldDraft] = useState(draft);
  if (!landing && heldDraft !== draft) setHeldDraft(draft);
  const formDraft = landing ? heldDraft : draft;

  useEffect(() => {
    if (!landing) return;
    const scroller = getAppScroller();
    let frame = 0;
    let quiet = 0;
    let last = Number.NaN;
    const started = performance.now();
    const land = () => setLanded(true);
    /* Back to the top first (the glide, or a jump under 关闭), then the result: done when the
       scroller is there, when the reader took the scroll over and it has stopped, or at the cap. */
    const watch = () => {
      const top = scroller?.scrollTop ?? 0;
      quiet = Math.abs(top - last) < 0.5 ? quiet + 1 : 0;
      last = top;
      if (top <= 1 || quiet >= 3 || performance.now() - started > LANDING_GLIDE_CAP_MS) land();
      else frame = requestAnimationFrame(watch);
    };
    scrollAppToTop();
    frame = requestAnimationFrame(watch);
    return () => cancelAnimationFrame(frame);
  }, [landing]);

  useEffect(() => {
    if (showResult) doneRef.current?.focus({ preventScroll: true });
  }, [showResult]);

  /* **继续发布 takes the result away with the button that was pressed**: the form returns, and its
     first control — the drop zone — takes the focus in the commit that swaps them, before the
     frame (NEW-2: it fell to the document and stayed there). Only a focus the swap left nowhere
     moves; one already somewhere live is kept. */
  const resultShown = useRef(showResult);
  useLayoutEffect(() => {
    const was = resultShown.current;
    resultShown.current = showResult;
    if (!was || showResult) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && active.isConnected) return;
    zoneRef.current?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
  }, [showResult]);

  /* One object URL per file, measured before it is shown, revoked when its preview goes. */
  const [preview, setPreview] = useState<Preview | null>(null);
  useEffect(() => {
    const file = formDraft.file;
    if (!file) return;
    const url = URL.createObjectURL(file);
    let current = true;
    void measureMedia(file, url).then((size) => {
      if (current) setPreview({ file, url, size });
      else URL.revokeObjectURL(url);
    });
    return () => {
      current = false;
    };
  }, [formDraft.file]);
  useEffect(() => {
    if (!preview) return;
    const { url } = preview;
    return () => URL.revokeObjectURL(url);
  }, [preview]);
  if (!formDraft.file && preview) setPreview(null);

  /* While a new file is read the zone keeps what it showed — for the 200ms a picture usually takes,
     a placeholder would be one more jump — and says it is reading only past that. */
  const readingFile = formDraft.file && preview?.file !== formDraft.file ? formDraft.file : null;
  const [slowFile, setSlowFile] = useState<File | null>(null);
  useEffect(() => {
    if (!readingFile) return;
    const timer = window.setTimeout(() => setSlowFile(readingFile), READING_GRACE_MS);
    return () => window.clearTimeout(timer);
  }, [readingFile]);
  const zone: 'prompt' | 'reading' | 'preview' = !formDraft.file
    ? 'prompt'
    : !readingFile
      ? 'preview'
      : slowFile === readingFile
        ? 'reading'
        : preview
          ? 'preview'
          : 'prompt';

  /* The progress row and the notice hold what they showed while they close. */
  const showBusy = busy || landing;
  const [rowJob, setRowJob] = useState<UploadJob | null>(null);
  if (busy && job !== rowJob) setRowJob(job);
  const noticeOutcome = outcome && outcome.kind !== 'uploaded' && !landing ? outcome : null;
  const [notice, setNotice] = useState<{ outcome: NoticeOutcome; seq: number } | null>(null);
  if (noticeOutcome && noticeOutcome !== notice?.outcome)
    setNotice({ outcome: noticeOutcome, seq: (notice?.seq ?? 0) + 1 });

  const selection = useUploadTags(formDraft, picked.categories, !!credential);
  const chosen = new Set(selection.resolved);
  if (formDraft.rating) chosen.add(formDraft.rating);

  const edit = (patch: Partial<Omit<UploadDraft, 'autoTags'>>, fields: (keyof Errors)[], removedTag?: string) => {
    if (!token) return;
    updateDraft(token, patch, removedTag);
    clearOutcome(token);
    if (fields.some((field) => errors[field])) {
      setErrors((previous) => {
        const next = { ...previous };
        for (const field of fields) delete next[field];
        return next;
      });
    }
  };

  const pickFile = (file: File) => {
    const problem = fileProblem(file);
    if (problem) {
      setErrors((previous) => ({ ...previous, file: problem }));
      return;
    }
    edit({ file }, ['file']);
  };

  /** Both fields write to the same draft. Split the chips by identity, never by input origin. */
  const addTags = (incoming: string[], artists = false) => {
    let rating: RatingTag | undefined;
    const list = new Set(readUploadDraft(token).tags);
    for (const tag of artists ? incoming.map(artistTag) : selection.fromInput(incoming)) {
      if (isUploadRating(tag)) rating = tag;
      else if (tag) list.add(tag);
    }
    if (rating) edit({ rating, tags: [...list] }, ['tags', 'rating']);
    else edit({ tags: [...list] }, ['tags']);
  };

  const removeTag = (tag: string) =>
    edit({ tags: draft.tags.filter((item) => selection.canonical(item) !== tag) }, ['tags'], tag);

  const submit = async () => {
    if (!token || !credential || credential.token !== token || busy || landing || tagging) return;
    for (const field of [artistField, tagField]) {
      if (field.current?.commit() === false) {
        field.current.focus();
        return;
      }
    }
    const current = readUploadDraft(token);
    const submission = { ...current, tags: selection.resolve(current.tags) };
    const found = validate(submission);
    setErrors(found);
    if (found.file) {
      zoneRef.current?.querySelector('button')?.focus();
      return;
    }
    if (found.rating) {
      ratingRef.current?.querySelector('input')?.focus();
      return;
    }
    if (found.tags) {
      tagField.current?.focus();
      return;
    }
    if (found.source) {
      sourceRef.current?.focus();
      return;
    }
    if (found.description) {
      descriptionRef.current?.focus();
      return;
    }
    /* Focus waits on the busy button, which keeps it (a disabled field would drop it). */
    submitRef.current?.focus();
    if (
      !(await confirm({
        title: '确认发布',
        message:
          '作品将通过当前绑定的 Derpibooru 账号直接发布。请确认拥有版权或授权、分级与标签准确，且 Derpibooru 尚无相同作品。多次违规可能导致账号被封禁。\n确定要发布此作品吗？',
        tone: 'filled',
      }))
    )
      return;
    if (readToken() !== token) return;
    const tagInput = uploadTagInput(submission.rating, submission.tags);
    void startUpload({
      credential,
      tagInput,
      navigate: (href) => router.push(href, { scroll: false }),
    });
  };

  const header = <PageHeader title="发布图片" />;

  let body;
  if (!ready || (token && !credential && !prompt)) {
    body = <UploadSkeleton />;
  } else if (!token) {
    body = <SignInRequired description="登录后即可发布作品到 Derpibooru" />;
  } else if (prompt) {
    body = (
      <EmptyState
        icon={<MdKey size={ICON.display} />}
        {...prompt}
        action={
          <ButtonLink href={settingsHref('account')} variant="filled" icon={<MdSettings />}>
            前往设置
          </ButtonLink>
        }
      />
    );
  } else {
    const staging = job?.phase === 'staging';
    const content = showResult ? (
      <section
        aria-labelledby="upload-done"
        className="rounded-md bg-success-container p-8 text-center text-on-success-container"
      >
        <span
          className="mx-auto mb-4 flex size-16 items-center justify-center rounded-full bg-success-fill text-on-fill"
          aria-hidden="true"
        >
          <MdCheck size={ICON.large} />
        </span>
        <h2 id="upload-done" ref={doneRef} tabIndex={-1} className="mb-2 text-title-l focus-visible:outline-hidden">
          发布成功
        </h2>
        <p className="text-body-m">
          图片 ID：<span className="text-body-m-emphasized font-mono">{uploaded}</span>
        </p>
        <p className="mb-6 mt-1 text-body-s">Derpibooru 处理完成后作品才会显示，不符合规范的作品不会通过审核</p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <ButtonLink href={`/pic/${uploaded}`} variant="filled">
            查看图片
          </ButtonLink>
          <Button variant="tonal" onClick={() => resetUpload(token)}>
            继续发布
          </Button>
        </div>
      </section>
    ) : (
      <div>
        <div ref={zoneRef}>
          <DropZone
            size="lg"
            disabled={showBusy}
            accept={UPLOAD_ACCEPT}
            onFile={pickFile}
            onReject={() =>
              setErrors((previous) => ({
                ...previous,
                file: '不支持此文件格式，请选择 PNG / JPG / GIF / WebP 图片或 WebM / MP4 视频',
              }))
            }
            filled={zone !== 'prompt'}
            aria-label={zone !== 'prompt' ? '更换文件' : '选择或拖拽要发布的图片或视频'}
          >
            {(dropState) => (
              <SizeSwap contentKey={zone === 'preview' && preview ? `preview:${preview.url}` : zone} className="w-full">
                {zone !== 'prompt' && formDraft.file ? (
                  <FilePreview
                    file={zone === 'preview' && preview ? preview.file : formDraft.file}
                    preview={zone === 'preview' ? preview : null}
                    disabled={showBusy}
                    dragging={dropState === 'dragging'}
                    onRemove={() => edit({ file: null }, ['file'])}
                  />
                ) : (
                  <div>
                    <MdCloudUpload
                      size={ICON.display}
                      className={cn('mx-auto mb-4', dropState !== 'dragging' && 'text-on-surface-variant')}
                      aria-hidden="true"
                    />
                    <p className={cn('mb-1 text-body-l-emphasized', dropState !== 'dragging' && 'text-on-surface')}>
                      点击选择或拖拽文件到此处
                    </p>
                    <p className={cn('text-body-m', dropState !== 'dragging' && 'text-on-surface-variant')}>
                      支持 PNG / JPG / GIF / WebP / WebM / MP4，最大 50 MB
                    </p>
                  </div>
                )}
              </SizeSwap>
            )}
          </DropZone>
          {errors.file && (
            <p role="alert" className="mt-1 text-body-s text-error">
              {errors.file}
            </p>
          )}
          <UploadAutoTags
            token={token}
            file={preview?.file === formDraft.file ? formDraft.file : null}
            result={selection.result}
            disabled={showBusy}
          />
        </div>

        <form
          noValidate
          className="mt-6 space-y-6"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <fieldset ref={ratingRef} aria-describedby={errors.rating ? 'upload-rating-error' : undefined}>
            <legend className="mb-2 text-label-l text-on-surface">
              分级<span className="text-on-surface-variant">（必选）</span>
            </legend>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              {RATING_TAGS.map((rating) => (
                <Radio
                  key={rating.tag}
                  name="upload-rating"
                  value={rating.tag}
                  checked={formDraft.rating === rating.tag}
                  disabled={showBusy}
                  onChange={() => edit({ rating: rating.tag }, ['rating', 'tags'])}
                  label={
                    <span>
                      {rating.label} <span className="text-on-surface-variant">{rating.tag}</span>
                    </span>
                  }
                />
              ))}
            </div>
            {errors.rating && (
              <p id="upload-rating-error" role="alert" className="mt-1 text-body-s text-error">
                {errors.rating}
              </p>
            )}
          </fieldset>

          <div className="space-y-4">
            <div data-list-layout="" className="space-y-4">
              <Field helper="选填，直接输入名字，多人用逗号分隔">
                <div ref={watchArtistField} className="rounded-sm bg-surface-container-highest">
                  <TagComboField
                    ref={artistField}
                    scope="artists"
                    onPickCategory={picked.remember}
                    allowChinese
                    label="艺术家"
                    placeholder="搜索或输入艺术家，回车添加"
                    chosen={chosen}
                    onAdd={(names) => addTags(names, true)}
                    disabled={showBusy}
                  />
                  <TagChipRow
                    animated
                    label="已添加的艺术家"
                    tags={selection.artists}
                    categories={selection.categories}
                    displayName={(tag) => tag.slice('artist:'.length)}
                    onRemove={removeTag}
                    fallbackFocus={() => artistField.current?.focus()}
                    disabled={showBusy}
                  />
                </div>
              </Field>
              <TagComboField
                ref={tagField}
                scope="upload"
                onPickCategory={picked.remember}
                label="添加标签"
                placeholder="搜索或输入标签，回车添加"
                chosen={chosen}
                onAdd={(tags) => addTags(tags)}
                disabled={showBusy}
                error={errors.tags}
                helper={`至少 ${MIN_UPLOAD_TAGS} 个（分级、艺术家也计入），用逗号分隔`}
              />
            </div>
            <TagWell
              animated
              level={2}
              title="已添加的标签"
              tags={selection.regular}
              categories={selection.categories}
              onRemove={removeTag}
              fallbackFocus={() => tagField.current?.focus()}
              empty="暂无标签"
              disabled={showBusy}
            />
          </div>

          <Input
            ref={sourceRef}
            type="url"
            label="来源链接"
            value={formDraft.source}
            disabled={showBusy}
            error={errors.source}
            helper="作品首次发布的地址（选填）"
            placeholder="https://"
            onChange={(event) => edit({ source: event.target.value }, ['source'])}
          />

          <Textarea
            ref={descriptionRef}
            label="作品描述"
            value={formDraft.description}
            disabled={showBusy}
            error={errors.description}
            helper="选填"
            rows={4}
            placeholder="介绍此作品"
            onChange={(event) => edit({ description: event.target.value }, ['description'])}
          />

          <div>
            {/* The phase in words, for a screen reader: a region that is always there and whose
                sentence changes is what gets said (the row's own text would announce every
                percent, or nothing at all as it opened). */}
            <p role="status" className="sr-only">
              {busy ? (staging ? '正在上传文件' : '正在提交到 Derpibooru…') : ''}
            </p>
            <Collapse open={noticeOutcome !== null}>
              {notice && (
                <div className="pb-6">
                  <OutcomeNotice key={notice.seq} outcome={notice.outcome} live={noticeOutcome !== null} />
                </div>
              )}
            </Collapse>
            <Collapse open={showBusy}>
              {rowJob && (
                <div className="pb-6">
                  <ProgressRow
                    job={rowJob}
                    onCancel={() => {
                      /* Focus waits on the submit button: this one leaves with its row. */
                      submitRef.current?.focus({ preventScroll: true });
                      cancelUpload(token);
                    }}
                  />
                </div>
              )}
            </Collapse>
            <p className="text-body-s text-on-surface-variant">
              发布即表示确认拥有作品授权并遵守{' '}
              <a
                href={DERPI_RULES}
                target="_blank"
                rel="noopener noreferrer"
                className="prose-link focus-visible:ring-2 focus-ring"
              >
                Derpibooru 上传规则
                <MdOpenInNew size={ICON.dense} className="ml-0.5 inline align-[-0.125em]" aria-hidden="true" />
              </a>
              ，勿重复上传已有图片
            </p>
            <Button
              ref={submitRef}
              type="submit"
              variant="filled"
              size="lg"
              fullWidth
              disabled={tagging}
              loading={showBusy}
              icon={<MdCloudUpload />}
              className="mt-6"
            >
              发布图片
            </Button>
          </div>
        </form>
      </div>
    );
    /* The form and its result are one box that changes what it shows (`SizeSwap`). The result is
       a screen shorter than the form, so the page's end — the footer — comes up into view as the
       box closes: it rises from the bottom of the screen to its floor on the slow effects
       response, rather than crossing into view in a frame. */
    body = (
      <SizeSwap contentKey={showResult ? 'result' : 'form'} endsPage>
        {content}
      </SizeSwap>
    );
  }

  return (
    <div className="mx-auto max-w-2xl">
      {header}
      {body}
      {confirmDialog}
    </div>
  );
}

'use client';

import { useSyncExternalStore } from 'react';
import { showToast } from '@/components/Toast';
import { apiErrorMessage, isAborted, isApiError, isRetryable } from '@/lib/api/errors';
import { recordWeeklyUpload } from '@/lib/api/tasks';
import {
  canAutoTag,
  createAutoTags,
  DUPLICATE_COMPLAINT,
  isUploadRating,
  stageUpload,
  submitDerpiImage,
  UPLOAD_CREDENTIAL_CHANGED,
  type DerpiUploadOutcome,
  type RatingTag,
} from '@/lib/api/upload';
import { derpiCredential, type DerpiCredential } from '@/lib/derpiCredential';
import { readToken, readUserInfo } from '@/lib/hooks';
import { sessionUser, tasks } from '@/lib/resources';
import { artistTag, isArtistTag } from '@/lib/tagInput';
import { autoTagStatus } from '@/lib/upload/queries';

/**
 * 发布图片's state that outlives the screen: the draft being filled in, and the upload in
 * flight. Both are module state rather than component state, because leaving the screen must
 * lose neither — a draft comes back as it was left, and an upload keeps going and says when it
 * has landed. A reload or a closed tab would lose both, so they ask first (`beforeunload`) —
 * an upload in flight from any screen, since closing the tab kills it; a draft only while the
 * screen that shows it is open (G4-007): from another screen the browser's generic question would
 * be about something nothing on screen names.
 *
 * Owned by the session that made it: a draft or a job whose owner is not the current session
 * reads as absent, and the upload's own writes check the session before they report.
 */

export type AutoTagState =
  | { phase: 'pending' | 'stopped'; manualTags: ReadonlySet<string> }
  | { phase: 'failed'; message: string; retryable: boolean; manualTags: ReadonlySet<string> }
  | { phase: 'empty' | 'unchanged' | 'undone'; firstFrameOnly: boolean }
  /** Only the additions still owned by the model may be undone or dropped on file change. */
  | {
      phase: 'applied';
      tags: string[];
      rating: RatingTag | null;
      firstFrameOnly: boolean;
      manualTags: ReadonlySet<string>;
    };

export interface UploadDraft {
  file: File | null;
  autoTags: AutoTagState | null;
  rating: RatingTag | null;
  tags: string[];
  source: string;
  description: string;
}

export const EMPTY_DRAFT: UploadDraft = Object.freeze({
  file: null,
  autoTags: null,
  rating: null,
  tags: [],
  source: '',
  description: '',
}) as UploadDraft;

/** What the last attempt ended in; `null` while nothing has been tried or after it is cleared. */
export type UploadOutcome = DerpiUploadOutcome;

export interface UploadJob {
  phase: 'staging' | 'submitting' | 'settled';
  /** The file transfer's share, 0–1, while staging; `null` before the first progress event. */
  progress: number | null;
  outcome: UploadOutcome | null;
}

interface State {
  owner: string | null;
  draft: UploadDraft;
  job: UploadJob | null;
}

let state: State = { owner: null, draft: EMPTY_DRAFT, job: null };
const listeners = new Set<() => void>();
let controller: AbortController | null = null;
let tagRequest: AbortController | null = null;
/** A completion belongs to the attempt that started it, even across account changes. */
let attemptId = 0;
/** A staged file's public URL, kept for a resubmission of the same file — it need not travel twice. */
let staged: { file: File; url: string; at: number } | null = null;
/** How long a staged URL is reused; the backend's temporary files are not kept forever. */
const STAGED_REUSE_MS = 10 * 60 * 1000;
/** Whether the screen is on show; an upload that lands while it is not says so in a toast. */
let screens = 0;
/**
 * The file whose last submission's answer was lost. Derpibooru refuses a picture it already has,
 * so when a resubmission of that very file is refused as a duplicate, the lost one most likely
 * landed — and the form says that, rather than calling the person's own upload a duplicate.
 */
let unconfirmedFile: File | null = null;
const LANDED = 'Derpibooru 已存在此作品，上一次未能确认的发布可能已成功，请前往查看你的上传以确认';

function emit(next: State) {
  state = next;
  syncUnloadGuard();
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function owned(owner: string | null): boolean {
  return owner !== null && state.owner === owner;
}

/** A draft with anything in it — what a reload would lose. */
export function draftHasContent(draft: UploadDraft): boolean {
  return Boolean(draft.file || draft.rating || draft.tags.length || draft.source.trim() || draft.description.trim());
}

function inFlight(job: UploadJob | null): boolean {
  return job !== null && job.phase !== 'settled';
}

/** What a reload would lose that the reader can see: an upload anywhere, a draft on its screen. */
function worthGuarding(): boolean {
  return inFlight(state.job) || (screens > 0 && draftHasContent(state.draft));
}

function onBeforeUnload(event: BeforeUnloadEvent) {
  if (!state.owner || readToken() !== state.owner || !worthGuarding()) return;
  event.preventDefault();
  /* Older engines show the prompt only for a non-empty return value. */
  event.returnValue = '';
}

let guarded = false;
function syncUnloadGuard() {
  if (typeof window === 'undefined') return;
  const want = worthGuarding();
  if (want === guarded) return;
  guarded = want;
  if (want) window.addEventListener('beforeunload', onBeforeUnload);
  else window.removeEventListener('beforeunload', onBeforeUnload);
}

const SERVER_SNAPSHOT: State = { owner: null, draft: EMPTY_DRAFT, job: null };

/** Event-time snapshot: both tag fields can commit before React renders the next draft. */
export function readUploadDraft(owner: string | null): UploadDraft {
  return owned(owner) ? state.draft : EMPTY_DRAFT;
}

/** The current session's draft and job. */
export function useUpload(owner: string | null): { draft: UploadDraft; job: UploadJob | null } {
  const snapshot = useSyncExternalStore(
    subscribe,
    () => state,
    () => SERVER_SNAPSHOT,
  );
  return owner !== null && snapshot.owner === owner
    ? { draft: snapshot.draft, job: snapshot.job }
    : { draft: EMPTY_DRAFT, job: null };
}

function cancelTagRequest() {
  tagRequest?.abort();
  tagRequest = null;
}

function withoutAutoTags(draft: UploadDraft): UploadDraft {
  const result = draft.autoTags;
  if (result?.phase !== 'applied') return { ...draft, autoTags: null };
  return {
    ...draft,
    autoTags: null,
    rating: result.rating ? null : draft.rating,
    tags: draft.tags.filter((tag) => !result.tags.includes(tag)),
  };
}

/** Change the draft. A different session's leftovers are dropped first. */
export function updateDraft(owner: string, patch: Partial<Omit<UploadDraft, 'autoTags'>>, removedTag?: string) {
  if (readToken() !== owner) return;
  if (!owned(owner)) discardAttempt();
  const base = owned(owner) ? state : { owner, draft: EMPTY_DRAFT, job: null };
  const changingFile = patch.file !== undefined && patch.file !== base.draft.file;
  if (changingFile) cancelTagRequest();
  const draft = { ...(changingFile ? withoutAutoTags(base.draft) : base.draft), ...patch };
  const result = draft.autoTags;
  /* A later answer, including a manual retry, must not resurrect a removed chip. */
  if (result && result.phase !== 'applied' && 'manualTags' in result && patch.tags) {
    const manualTags = new Set([...result.manualTags, ...patch.tags]);
    // A bare dictionary key can already be displayed and removed as artist:name.
    if (removedTag) manualTags.add(removedTag);
    draft.autoTags = { ...result, manualTags };
  }
  if (result?.phase === 'applied' && (patch.tags || patch.rating !== undefined)) {
    const tags = result.tags.filter((tag) => draft.tags.includes(tag));
    const rating = patch.rating === undefined ? result.rating : null;
    /* A removed tag added back by hand now belongs to the user. */
    draft.autoTags =
      tags.length || rating ? { ...result, tags, rating } : { phase: 'undone', firstFrameOnly: result.firstFrameOnly };
  }
  emit({ ...base, owner, draft });
}

/** Only an explicit press for this file may start analysis. The draft, not the page, owns it. */
export async function startAutoTags(owner: string, file: File) {
  const previous = state.draft.autoTags;
  if (
    !owned(owner) ||
    readToken() !== owner ||
    state.draft.file !== file ||
    !canAutoTag(file) ||
    inFlight(state.job) ||
    (previous && previous.phase !== 'stopped' && (previous.phase !== 'failed' || !previous.retryable)) ||
    !autoTagStatus.peek({ token: owner }).data
  )
    return;

  const request = new AbortController();
  tagRequest = request;
  const manualTags = previous?.manualTags ?? new Set(state.draft.tags);
  emit({ ...state, draft: { ...state.draft, autoTags: { phase: 'pending', manualTags } } });
  const answer = await createAutoTags(owner, file, request.signal).then(
    ({ tags, first_frame_only: firstFrameOnly = false }) => ({ tags, firstFrameOnly }),
    (error: unknown) => ({ error }),
  );
  /* File replacement, reset and a new owner revoke this request even if abort lost the race. */
  if (tagRequest !== request || state.draft.autoTags?.phase !== 'pending') return;
  tagRequest = null;
  const edited = state.draft.autoTags.manualTags;
  const draft = state.draft;
  if (readToken() !== owner) {
    emit({ ...state, draft: { ...draft, autoTags: null } });
    return;
  }

  if ('error' in answer) {
    const { error } = answer;
    const unavailable = isApiError(error) && error.code === 'AUTO_TAG_NOT_CONFIGURED';
    if (unavailable) autoTagStatus.write({ token: owner }, false, { fresh: true });
    const autoTags: AutoTagState = isAborted(error)
      ? { phase: 'stopped', manualTags: edited }
      : {
          phase: 'failed',
          message: apiErrorMessage(error, '自动打标失败，请稍后重试'),
          retryable: isRetryable(error),
          manualTags: edited,
        };
    emit({ ...state, draft: { ...draft, autoTags } });
    return;
  }

  /* Merge against the latest edits, never the snapshot from when the button was pressed. */
  const { firstFrameOnly } = answer;
  const incoming = [...new Set(answer.tags.map((tag) => (isArtistTag(tag) ? artistTag(tag) : tag)).filter(Boolean))];
  const ratings = incoming.filter(isUploadRating);
  const rating = !draft.rating && ratings.length === 1 ? ratings[0] : null;
  const tags = incoming.filter((tag) => !isUploadRating(tag) && !edited.has(tag));
  if (!tags.length && !rating) {
    const autoTags: AutoTagState = { phase: incoming.length ? 'unchanged' : 'empty', firstFrameOnly };
    emit({ ...state, draft: { ...draft, autoTags } });
    return;
  }
  emit({
    owner,
    job: null,
    draft: {
      ...draft,
      rating: rating ?? draft.rating,
      tags: [...draft.tags, ...tags],
      autoTags: { phase: 'applied', tags, rating, firstFrameOnly, manualTags: edited },
    },
  });
}

/** Stop waiting locally. Analysis already accepted by the server can still finish. */
export function cancelAutoTags(owner: string, file: File) {
  if (!owned(owner) || readToken() !== owner || state.draft.file !== file || state.draft.autoTags?.phase !== 'pending')
    return;
  cancelTagRequest();
  emit({ ...state, draft: { ...state.draft, autoTags: { ...state.draft.autoTags, phase: 'stopped' } } });
}

export function undoAutoTags(owner: string, file: File) {
  if (
    !owned(owner) ||
    readToken() !== owner ||
    state.draft.file !== file ||
    inFlight(state.job) ||
    state.draft.autoTags?.phase !== 'applied'
  )
    return;
  const autoTags: AutoTagState = { phase: 'undone', firstFrameOnly: state.draft.autoTags.firstFrameOnly };
  emit({ owner, job: null, draft: { ...withoutAutoTags(state.draft), autoTags } });
}

/** A new draft owner cannot reuse a URL, cancellation handle or uncertain result from the old one. */
function discardAttempt() {
  cancelTagRequest();
  attemptId += 1;
  const previous = controller;
  controller = null;
  previous?.abort();
  staged = null;
  unconfirmedFile = null;
}

/** Start again: an empty draft, and the last outcome forgotten. */
export function resetUpload(owner: string) {
  if (readToken() !== owner || (owned(owner) && inFlight(state.job))) return;
  discardAttempt();
  emit({ owner, draft: EMPTY_DRAFT, job: null });
}

/** Forget the last outcome (the form is being edited again); the draft stays. */
export function clearOutcome(owner: string) {
  if (!owned(owner) || !state.job || inFlight(state.job)) return;
  emit({ ...state, job: null });
}

/**
 * The screen counts itself in and out, so a landing upload knows whether anyone is watching — and
 * the draft's unload guard is armed only while somebody is.
 */
export function attachUploadScreen(): () => void {
  screens += 1;
  syncUnloadGuard();
  return () => {
    screens = Math.max(0, screens - 1);
    syncUnloadGuard();
  };
}

/** Stops the file transfer. The submission step cannot be called back — it may already have landed. */
export function cancelUpload(owner: string) {
  if (!owned(owner) || state.job?.phase !== 'staging') return;
  controller?.abort();
}

function setJob(owner: string, job: UploadJob | null) {
  if (!owned(owner)) return;
  emit({ ...state, job });
}

export interface UploadRequest {
  /** Snapshot from when the confirmation opened, not the account in effect after it closed. */
  credential: DerpiCredential;
  tagInput: string;
  /** In-app navigation, for the toast an upload that lands after the screen was left shows. */
  navigate: (href: string) => void;
}

function sameCredential(confirmed: DerpiCredential): boolean {
  const current = derpiCredential(readUserInfo());
  return current?.token === confirmed.token && current.revision === confirmed.revision;
}

/**
 * Stage the draft's file (unless this very file was staged moments ago), then hand it to
 * Derpibooru. Never throws; the outcome lands on the job.
 */
export async function startUpload({ credential, tagInput, navigate }: UploadRequest): Promise<void> {
  const { token: owner } = credential;
  if (readToken() !== owner || !owned(owner) || inFlight(state.job) || state.draft.autoTags?.phase === 'pending')
    return;
  const { file, source, description } = state.draft;
  if (!file) return;

  if (!sameCredential(credential)) {
    showToast(UPLOAD_CREDENTIAL_CHANGED, 'error');
    return;
  }

  const attempt = ++attemptId;
  const transfer = new AbortController();
  controller = transfer;
  const { signal } = transfer;
  const current = () => attemptId === attempt && owned(owner);
  const stale = () => {
    if (current() && readToken() === owner) return false;
    if (controller === transfer) controller = null;
    if (current()) setJob(owner, null);
    return true;
  };
  let url = staged && staged.file === file && Date.now() - staged.at < STAGED_REUSE_MS ? staged.url : null;

  if (!url) {
    setJob(owner, { phase: 'staging', progress: null, outcome: null });
    try {
      url = await stageUpload(owner, file, {
        signal,
        onProgress: (fraction) => {
          if (current() && readToken() === owner && state.job?.phase === 'staging') {
            setJob(owner, { ...state.job, progress: fraction });
          }
        },
      });
      if (stale()) return;
      staged = { file, url, at: Date.now() };
    } catch (error) {
      if (stale()) return;
      if (controller === transfer) controller = null;
      if (isAborted(error)) {
        setJob(owner, null);
        return;
      }
      setJob(owner, {
        phase: 'settled',
        progress: null,
        outcome: {
          kind: 'rejected',
          fields: {},
          message: apiErrorMessage(error, '作品暂存失败，请重试'),
        },
      });
      if (screens === 0 && readToken() === owner) {
        showToast('作品发布失败', 'error', {
          action: { label: '查看', onClick: () => navigate('/upload') },
        });
      }
      return;
    }
  }

  if (stale()) return;
  controller = null;
  /* Staging can outlive the confirmation. The backend also checks this exact revision
     immediately before sending, including changes from a different device. */
  if (signal.aborted || !sameCredential(credential)) {
    setJob(owner, null);
    if (!signal.aborted) showToast(UPLOAD_CREDENTIAL_CHANGED, 'error');
    return;
  }
  setJob(owner, { phase: 'submitting', progress: 1, outcome: null });
  let outcome: UploadOutcome = await submitDerpiImage({
    credential,
    url,
    tagInput,
    source: source.trim() || undefined,
    description: description.trim() || undefined,
  });
  if (stale()) return;
  if (!sameCredential(credential)) {
    /* A sent write cannot be cancelled. Never clear the draft or report a success against
       the replacement account; keep the duplicate warning for a possible later attempt. */
    outcome =
      outcome.kind === 'rejected'
        ? { kind: 'rejected', fields: {}, message: UPLOAD_CREDENTIAL_CHANGED }
        : {
            kind: 'unconfirmed',
            message: '发布期间绑定信息已变更，请先在原 Derpibooru 账号核对发布结果，避免重复上传',
          };
  } else if (outcome.kind === 'rejected' && outcome.credentialConflict) {
    sessionUser.expire({ token: owner });
  }

  if (outcome.kind === 'rejected' && unconfirmedFile === file && outcome.fields.image === DUPLICATE_COMPLAINT) {
    outcome = { kind: 'unconfirmed', message: LANDED };
  } else if (outcome.kind === 'rejected' && outcome.fields.image) {
    /* A file Derpibooru could not fetch or read is staged again on the next attempt. */
    staged = null;
  }
  /* A later refusal (e.g. an expired staging URL) says nothing about an earlier lost reply. */
  if (outcome.kind === 'unconfirmed') unconfirmedFile = file;
  else if (outcome.kind === 'uploaded' || unconfirmedFile !== file) unconfirmedFile = null;
  if (outcome.kind === 'uploaded') {
    staged = null;
    /* Counts toward the weekly task — fire-and-forget, only for an upload Derpibooru confirmed,
       naming the id it gave (the backend counts each image once). */
    void recordWeeklyUpload(owner, outcome.imageId).then(
      () => tasks.expire({ token: owner }),
      () => {},
    );
    emit({ owner, draft: EMPTY_DRAFT, job: { phase: 'settled', progress: 1, outcome } });
    if (screens === 0) {
      showToast(`已发布作品，图片 ID：${outcome.imageId}`, 'success', {
        action: { label: '查看', onClick: () => navigate(`/pic/${outcome.imageId}`) },
      });
    }
    return;
  }
  setJob(owner, { phase: 'settled', progress: null, outcome });
  if (screens === 0) {
    showToast(outcome.kind === 'unconfirmed' ? '未能确认作品是否已发布' : '作品发布失败', 'error', {
      action: { label: '查看', onClick: () => navigate('/upload') },
    });
  }
}

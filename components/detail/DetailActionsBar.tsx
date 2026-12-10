'use client';

import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { useAuthModal } from '@/components/AuthModal';
import Menu, { type MenuAction } from '@/components/Menu';
import { showToast } from '@/components/Toast';
import DetailActions from '@/components/detail/DetailActions';
import DetailVotes from '@/components/detail/DetailVotes';
import { MdSend } from '@/components/icons/messages';
import { pathIcon } from '@/components/icons/SvgIcon';
import { apiErrorMessage } from '@/lib/api/errors';
import { shareThumbUrl, type ShareTarget } from '@/lib/api/messages';
import { reportImage } from '@/lib/api/picpony';
import { addPrivacyFave } from '@/lib/api/favorites';
import { getBrowsingSettings } from '@/lib/api/client';
import { createShareLink } from '@/lib/api/share';
import { plainTextOf } from '@/lib/derpiMarkup';
import { isVideoImage } from '@/lib/mediaSize';
import { favoritesHref, goesToPrivacySpace, resolveDefaultFolder, type DefaultFolder } from '@/lib/favorites';
import { favouriteImage, favouritesChanged, restoreFavourite, unfavouriteImage } from '@/lib/favoritesActions';
import {
  addPrivacyPictures,
  isInPrivacySpace,
  removeFromPrivacy,
  restoreToPrivacy,
  usePrivacyFaved,
} from '@/lib/favoritesPrivacy';
import { readToken, useSession } from '@/lib/hooks';
import { ICON } from '@/lib/icons';
import { SKIP, useResource } from '@/lib/resource';
import { faveFolders, faveIds as faveIdsResource } from '@/lib/resources';
import { SYNCED_SETTINGS, type SyncedId, type SyncedSetting, type SyncedValues } from '@/lib/settingsSync';
import { useIconToss } from '@/lib/useIconToss';
import type { ImagePreview, PonyImage } from '@/lib/types/image';
import { copyText } from '@/lib/utils';

const SYNCED_SETTING_MAP = new Map<SyncedId, SyncedSetting<unknown>>(
  SYNCED_SETTINGS.map((entry) => [entry.id as SyncedId, entry]),
);

/**
 * Read a synced preference on demand inside click handlers instead of subscribing four
 * `useSyncExternalStore` + JSON round-trips during `<PicDetail>`'s `opening.landed` mount.
 */
function readSyncedSetting<K extends SyncedId>(id: K): SyncedValues[K] {
  return SYNCED_SETTING_MAP.get(id)!.read() as SyncedValues[K];
}

const LinkGlyph = /*#__PURE__*/ pathIcon(
  'M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7c-2.76 0-5 2.24-5 5s2.24 5 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1M8 13h8v-2H8zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4c2.76 0 5-2.24 5-5s-2.24-5-5-5',
);
const IosShareGlyph = /*#__PURE__*/ pathIcon(
  'm16 5-1.42 1.42-1.59-1.59V16h-1.98V4.83L9.42 6.42 8 5l4-4zm4 5v11c0 1.1-.9 2-2 2H6a2 2 0 0 1-2-2V10c0-1.11.89-2 2-2h3v2H6v11h12V10h-3V8h3a2 2 0 0 1 2 2',
);

const FolderPicker = dynamic(() => import('@/components/favorites/FolderPicker'), {
  ssr: false,
  loading: () => null,
});

const ReportDialog = dynamic(() => import('@/components/detail/ReportDialog'), {
  ssr: false,
  loading: () => null,
});

interface ShareContactRequest {
  seq: number;
  target: ShareTarget;
}

const LazyShareToContactBridge = dynamic(
  () =>
    import('@/components/ShareToContactDialog').then((mod) => {
      function ShareToContactBridge({ request }: { request: ShareContactRequest }) {
        const { share, shareDialog } = mod.useShareToContact();
        const lastSeqRef = useRef(0);
        useEffect(() => {
          if (request.seq === lastSeqRef.current) return;
          lastSeqRef.current = request.seq;
          share(request.target);
        }, [request, share]);
        return shareDialog;
      }
      return { default: ShareToContactBridge };
    }),
  { ssr: false, loading: () => null },
);

// ---------------------------------------------------------------------------
// Sharing — the original front end's contract, through B3's `lib/api/share.ts`
// ---------------------------------------------------------------------------

/** Short links made this page life, per picture: a second copy does not store a second row. */
const shareLinks = new Map<number, string>();

const shareTitle = (id: number) => `PicPony 图片 #${id}`;

/** The link preview's line: the description's first words, else an invitation. */
function shareDescription(description: string | null | undefined): string {
  const text = plainTextOf(description).replace(/\s+/g, ' ').trim();
  if (!text) return '点击查看图片详情';
  const chars = Array.from(text);
  return chars.length > 40 ? `${chars.slice(0, 40).join('')}…` : text;
}

/** The short link for the picture (the long one when the backend cannot make one). */
async function imageShareLink(image: ImagePreview, token: string | null): Promise<string> {
  const cached = shareLinks.get(image.id);
  if (cached) return cached;
  const link = await createShareLink(
    {
      targetUrl: new URL(`/pic/${image.id}`, window.location.origin).href,
      title: shareTitle(image.id),
      desc: shareDescription(image.description),
      imageId: image.id,
    },
    { token },
  );
  if (link.short) shareLinks.set(image.id, link.url);
  return link.url;
}

async function copyLink(url: string): Promise<boolean> {
  if (!(await copyText(url))) return false;
  showToast('已复制分享链接', 'success');
  return true;
}

/**
 * 复制链接. The link is made over the network first, and some browsers only allow a clipboard
 * write inside the gesture that asked for it — by the time the link exists that gesture can be
 * spent, so a copy that fails is offered again as a tap (B3's search share does the same).
 */
async function copyImageLink(image: ImagePreview, token: string | null): Promise<void> {
  const url = await imageShareLink(image, token);
  if (await copyLink(url)) return;
  showToast('已生成分享链接', 'info', {
    action: {
      label: '复制',
      onClick: () => {
        void copyLink(url).then((copied) => {
          if (!copied) showToast('复制失败，请检查剪贴板权限', 'error');
        });
      },
    },
  });
}

/** 分享到其他应用: the system share sheet, with the same link and words. */
async function shareImageNatively(image: ImagePreview, token: string | null): Promise<void> {
  const url = await imageShareLink(image, token);
  const data: ShareData = {
    title: shareTitle(image.id),
    text: shareDescription(image.description),
    url,
  };
  const open = () =>
    navigator.share(data).then(
      () => {},
      (error: unknown) => {
        const name = error instanceof DOMException ? error.name : '';
        /* The reader closed the sheet: nothing to say. */
        if (name === 'AbortError') return;
        /* The gesture was spent waiting for the link: offer the sheet again, from a fresh tap. */
        if (name === 'NotAllowedError') {
          showToast('已生成分享链接', 'info', {
            action: { label: '分享', onClick: () => void open() },
          });
          return;
        }
        void copyImageLink(image, token);
      },
    );
  await open();
}

// ---------------------------------------------------------------------------
// The picture's actions, at module scope (the React Compiler lowers no `finally` in a component)
// ---------------------------------------------------------------------------

type Outcome = { ok: true } | { ok: false; message: string };
type FavePress =
  | { ok: true; kind: 'faved'; folderName: string }
  | { ok: true; kind: 'unfaved'; previous: number[] }
  | { ok: true; kind: 'privacy' }
  | { ok: true; kind: 'privacy-removed' }
  | { ok: true; kind: 'picker' }
  | { ok: false; message: string };

/**
 * One press on 收藏, in the original front end's order (`handleFaveClick`): a picture not yet
 * favourited that the auto-privacy rule claims goes to the privacy space instead; then, with
 * 一键收藏 off, the press opens the folder picker; otherwise it toggles — into the default
 * folder, or out of favourites altogether (`fave: false`, which cannot add; 撤销 puts it back).
 *
 * It starts from the shared complete index (`faveIds`), even when the press beats the screen's
 * first read: a cold key must not be written as a one-item list. Every cache that knows the
 * picture's state is corrected or re-read by `lib/favoritesActions.ts`.
 */
async function sendFavePress(
  token: string,
  image: PonyImage,
  choice: { oneTap: boolean; defaultFolder: DefaultFolder; autoPrivacy: boolean },
): Promise<FavePress> {
  try {
    const index = await faveIdsResource.read({ token });
    if (readToken() !== token) return { ok: false, message: '登录状态已改变，请重新操作' };
    const faved = index.ids.includes(image.id);
    /* Favourited into the privacy space (by the auto-privacy rule, or from the space itself): the
       star is lit, so a press takes it out again — never a second copy sent in. */
    if (!faved && isInPrivacySpace(token, image.id)) {
      const { failed } = await removeFromPrivacy(token, [image.id]);
      if (failed[0]) throw failed[0].error;
      return { ok: true, kind: 'privacy-removed' };
    }
    const contentFilter = getBrowsingSettings().contentFilter;
    if (
      goesToPrivacySpace({
        alreadyFaved: faved,
        autoPrivacy: choice.autoPrivacy,
        contentFilter,
        tags: image.tags,
      })
    ) {
      await addPrivacyFave(token, image);
      if (readToken() === token) {
        addPrivacyPictures(token, [image]);
        favouritesChanged(token);
      }
      return { ok: true, kind: 'privacy' };
    }
    if (!choice.oneTap) return { ok: true, kind: 'picker' };
    if (faved) {
      const { previous } = await unfavouriteImage(token, image.id);
      return { ok: true, kind: 'unfaved', previous };
    }
    /* A chosen folder that has since gone falls back to the main folder, as the list says. */
    let target = choice.defaultFolder;
    if (target.id > 0) {
      const list = faveFolders.peek({ token }).data ?? (await faveFolders.read({ token }).catch(() => null));
      if (list) target = resolveDefaultFolder(list.folders, target);
    }
    await favouriteImage(token, image.id, target.id);
    return { ok: true, kind: 'faved', folderName: target.name };
  } catch (error) {
    return { ok: false, message: apiErrorMessage(error, '收藏失败') };
  }
}

async function sendReport(token: string, imageId: number, reason: string): Promise<Outcome> {
  try {
    await reportImage(token, imageId, reason);
    return { ok: true };
  } catch (error) {
    return { ok: false, message: apiErrorMessage(error, '举报提交失败') };
  }
}

export interface DetailActionsBarProps {
  imageId: number;
  image: ImagePreview;
  record: PonyImage | null;
  recordPending: boolean;
  deferredBodyReady: boolean;
  downloading: boolean;
  canTranslate: boolean;
  translationShown: boolean;
  translationBusy: boolean;
  onDownload: () => void;
  onTranslate: () => void;
  onLayeredChange: (layered: boolean) => void;
}

/**
 * Memoized action row + lazy action dialogs (`FolderPicker`, `ReportDialog`, `ShareToContactDialog`).
 * Owns favourites, sharing and report state so their resource reads and modal toggles never
 * re-render `PicDetail`, `DetailHeader`, `DetailImage` or `DetailBodyTail`.
 */
const DetailActionsBar = memo(function DetailActionsBar({
  imageId,
  image,
  record,
  recordPending,
  deferredBodyReady,
  downloading,
  canTranslate,
  translationShown,
  translationBusy,
  onDownload,
  onTranslate,
  onLayeredChange,
}: DetailActionsBarProps) {
  const router = useRouter();
  const { openAuth } = useAuthModal();
  const session = useSession();

  const favesRead = useResource(faveIdsResource, deferredBodyReady && session.token ? { token: session.token } : SKIP);
  /* In the privacy space counts: the auto-privacy rule sends an explicit picture there rather than
     to a folder, and the star went on reading 未收藏 after it. */
  const privacyFaved = usePrivacyFaved(deferredBodyReady ? session.token : null, imageId);
  const isFaved = (favesRead.data?.ids.includes(imageId) ?? false) || privacyFaved;
  const { ref: faveButtonRef, toss: tossFaveIcon } = useIconToss(imageId);
  const [favePending, setFavePending] = useState<{ imageId: number; token: string } | null>(null);
  /* The picture whose star the user pressed on: the fill plays for that press only. Keyed on the
     picture, so walking to a neighbour that is already a favourite does not replay it, and the
     star lighting up because the favourites list arrived after the detail did is not a press. */
  const [faveFillFor, setFaveFillFor] = useState<number | null>(null);
  const faveBusy = favePending?.imageId === imageId && favePending.token === session.token;

  /* 收藏到…, per picture: stepping to the next one closes it. */
  const [pickerFor, setPickerFor] = useState<number | null>(null);
  const pickerOpen = pickerFor === imageId && session.token !== null;
  const [pickerLatchedId, setPickerLatchedId] = useState<number | null>(null);
  if (pickerOpen && pickerLatchedId !== imageId) setPickerLatchedId(imageId);

  const [shareMenu, setShareMenu] = useState<{ imageId: number; native: boolean } | null>(null);
  const shareOpen = shareMenu?.imageId === imageId;
  const [shareMenuLatched, setShareMenuLatched] = useState(false);
  if (shareOpen && !shareMenuLatched) setShareMenuLatched(true);
  const [sharingId, setSharingId] = useState<number | null>(null);
  const shareButtonRef = useRef<HTMLButtonElement>(null);
  const [shareContactRequest, setShareContactRequest] = useState<ShareContactRequest | null>(null);

  /* The report's words are kept per picture for the life of the view: a failed submit, a sign-in
     asked for mid-sentence, a dialog closed and opened again — none of them loses them. */
  const [report, setReport] = useState<{ imageId: number; open: boolean; reason: string }>({
    imageId,
    open: false,
    reason: '',
  });
  const reportState = report.imageId === imageId ? report : { imageId, open: false, reason: '' };
  const [reportLatched, setReportLatched] = useState(false);
  if (reportState.open && !reportLatched) setReportLatched(true);
  const [reportBusy, setReportBusy] = useState(false);

  const actionsLayered = pickerOpen || reportState.open || shareOpen;
  const lastLayeredRef = useRef(false);
  useLayoutEffect(() => {
    if (lastLayeredRef.current === actionsLayered) return;
    lastLayeredRef.current = actionsLayered;
    onLayeredChange(actionsLayered);
  }, [actionsLayered, onLayeredChange]);
  useEffect(
    () => () => {
      if (lastLayeredRef.current) {
        lastLayeredRef.current = false;
        onLayeredChange(false);
      }
    },
    [onLayeredChange],
  );

  const handleToggleFave = () => {
    const token = readToken();
    if (!token) {
      openAuth('login');
      return;
    }
    if (faveBusy) return;
    const oneTapFave = readSyncedSetting('defaultFaveToMain');
    const defaultFolder = readSyncedSetting('defaultFaveFolder');
    const autoPrivacy = readSyncedSetting('autoPrivacyFaves');
    const showPrivacySpace = readSyncedSetting('showPrivacyFaves');
    /* The full record when it has landed — the privacy space stores it whole — else the row. */
    const target = (record ?? image) as PonyImage;
    const targetId = target.id;
    /* A press on a lit star unfavourites: with 一键收藏 on, or when the picture is only in the
       privacy space, which a press takes it out of whatever that setting says. */
    const privacyOnly = privacyFaved && !(favesRead.data?.ids.includes(targetId) ?? false);
    const cancelToss = isFaved && (oneTapFave || privacyOnly) ? tossFaveIcon() : undefined;
    /* Cleared on an un-fave, so a failed one putting the star back is not a press. */
    setFaveFillFor(isFaved ? null : targetId);
    setFavePending({ imageId: targetId, token });
    void sendFavePress(token, target, { oneTap: oneTapFave, defaultFolder, autoPrivacy }).then((outcome) => {
      setFavePending((current) => (current?.imageId === targetId && current.token === token ? null : current));
      if (readToken() !== token || !outcome.ok || (outcome.kind !== 'unfaved' && outcome.kind !== 'privacy-removed'))
        cancelToss?.();
      /* A different account now: nothing of this answer is said to it. */
      if (readToken() !== token) return;
      if (!outcome.ok) {
        showToast(outcome.message, 'error');
        return;
      }
      if (outcome.kind === 'picker') {
        setPickerFor(targetId);
      } else if (outcome.kind === 'privacy') {
        showToast('露骨图片已自动收藏到隐私空间', 'info', {
          action: showPrivacySpace
            ? {
                label: '查看',
                onClick: () => router.push(favoritesHref('privacy'), { scroll: false }),
              }
            : { label: '设置', onClick: () => router.push('/settings', { scroll: false }) },
        });
      } else if (outcome.kind === 'privacy-removed') {
        showToast('已从隐私空间取消收藏', 'success', {
          action: {
            label: '撤销',
            onClick: () =>
              void restoreToPrivacy(token, target).catch((error: unknown) =>
                showToast(apiErrorMessage(error, '撤销失败'), 'error'),
              ),
          },
        });
      } else if (outcome.kind === 'faved') {
        showToast(`已收藏到「${outcome.folderName}」`, 'success', {
          action: { label: '更改', onClick: () => setPickerFor(targetId) },
        });
      } else {
        showToast('已取消收藏', 'success', {
          action: {
            label: '撤销',
            onClick: () =>
              void restoreFavourite(token, targetId, outcome.previous, defaultFolder.id).catch((error: unknown) =>
                showToast(apiErrorMessage(error, '撤销失败'), 'error'),
              ),
          },
        });
      }
    });
  };

  const handleOpenFolderPicker = () => {
    if (!readToken()) {
      openAuth('login');
      return;
    }
    setPickerFor(image.id);
  };

  const handleShareSelect = (value: string) => {
    const token = readToken();
    if (value === 'contact') {
      setShareContactRequest((current) => ({
        seq: (current?.seq ?? 0) + 1,
        target: {
          kind: 'image',
          imageId: image.id,
          thumbUrl: shareThumbUrl(image.representations),
        },
      }));
      return;
    }
    const targetId = image.id;
    const done = () => setSharingId((current) => (current === targetId ? null : current));
    setSharingId(targetId);
    const task = value === 'native' ? shareImageNatively(image, token) : copyImageLink(image, token);
    void task.then(done, done);
  };

  const handleReportPress = () => {
    if (!readToken()) {
      openAuth('login');
      return;
    }
    setReport({ ...reportState, open: true });
  };

  const handleReportSubmit = () => {
    const reason = reportState.reason.trim();
    if (!reason || reportBusy) return;
    const token = readToken();
    if (!token) {
      /* The session ended mid-sentence: sign in, and the words are still here afterwards. */
      openAuth('login');
      return;
    }
    const targetId = imageId;
    setReportBusy(true);
    void sendReport(token, targetId, reason).then((outcome) => {
      setReportBusy(false);
      if (!outcome.ok) {
        showToast(outcome.message, 'error');
        return;
      }
      showToast('已提交举报', 'success');
      setReport((current) => (current.imageId === targetId ? { imageId: targetId, open: false, reason: '' } : current));
    });
  };

  const mountShareMenu = shareMenuLatched || shareOpen;
  const shareItems: MenuAction[] = mountShareMenu
    ? [
        { value: 'copy', label: '复制链接', icon: <LinkGlyph size={ICON.standard} /> },
        ...(shareMenu?.native
          ? [{ value: 'native', label: '分享到其他应用', icon: <IosShareGlyph size={ICON.standard} /> }]
          : []),
        { value: 'contact', label: '分享给联系人', icon: <MdSend size={ICON.standard} /> },
      ]
    : [];

  return (
    <>
      <DetailActions
        imageId={image.id}
        isFaved={isFaved}
        faveFill={faveFillFor === imageId}
        faveBusy={faveBusy}
        downloading={downloading}
        isVideo={isVideoImage(record ?? image)}
        sharing={sharingId === image.id}
        pickerOpen={pickerOpen}
        shareOpen={shareOpen}
        canTranslate={canTranslate}
        translationShown={translationShown}
        translationBusy={translationBusy}
        faveRef={faveButtonRef}
        shareRef={shareButtonRef}
        onDownload={onDownload}
        onFave={handleToggleFave}
        onPickFolder={handleOpenFolderPicker}
        onShare={() => setShareMenu(shareOpen ? null : { imageId, native: typeof navigator.share === 'function' })}
        onTranslate={onTranslate}
        onReport={handleReportPress}
        center={
          recordPending || (typeof record?.upvotes === 'number' && typeof record?.downvotes === 'number') ? (
            <DetailVotes image={record} pending={recordPending} />
          ) : undefined
        }
      >
        {mountShareMenu && (
          <Menu
            open={shareOpen}
            onClose={() => setShareMenu(null)}
            anchorRef={shareButtonRef}
            aria-label="分享"
            items={shareItems}
            onSelect={handleShareSelect}
          />
        )}
      </DetailActions>
      {(reportLatched || reportState.open) && (
        <ReportDialog
          open={reportState.open}
          reason={reportState.reason}
          busy={reportBusy}
          onReasonChange={(reason) => setReport({ ...reportState, reason })}
          onSubmit={handleReportSubmit}
          onClose={() => setReport({ ...reportState, open: false })}
        />
      )}
      {shareContactRequest !== null && <LazyShareToContactBridge request={shareContactRequest} />}
      {session.token && (pickerOpen || pickerLatchedId === imageId) && (
        <FolderPicker
          key={`${session.token}:${imageId}`}
          open={pickerOpen}
          token={session.token}
          imageId={imageId}
          onClose={() => setPickerFor((current) => (current === imageId ? null : current))}
        />
      )}
    </>
  );
});

export default DetailActionsBar;

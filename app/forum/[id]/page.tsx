'use client';

import { Suspense, use, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { MdDeleteOutline, MdEdit, MdIosShare, MdLink, MdOutlineThumbUp, MdThumbUp } from 'react-icons/md';
import { MoreGlyph, ShareGlyph } from '@/components/icons/actionGlyphs';
import Button from '@/components/Button';
import Card from '@/components/Card';
import ErrorRetry from '@/components/ErrorRetry';
import EmptyState from '@/components/EmptyState';
import FadeInImage from '@/components/FadeInImage';
import IconButton from '@/components/IconButton';
import { PageLoadingIndicator } from '@/components/LoadingIndicator';
import Menu, { type MenuAction } from '@/components/Menu';
import PageBack from '@/components/PageBack';
import { showToast } from '@/components/Toast';
import { useAuthModal } from '@/components/AuthModal';
import { useConfirm } from '@/components/ConfirmDialog';
import ForumAuthor from '@/components/forum/ForumAuthor';
import ForumPostBody from '@/components/forum/ForumPostBody';
import { CategoryBadge, PinnedBadge } from '@/components/forum/ForumBadges';
import ReplyComposer, { type ReplyTarget } from '@/components/forum/ReplyComposer';
import ThreadComments, { replyElementId } from '@/components/forum/ThreadComments';
import { copyPostLink, removeComment, removePost, sendLike, sharePostNatively } from '@/components/forum/threadActions';
import { findForumReplyPage, FORUM_STAFF_ROLES } from '@/lib/api/forum';
import { apiErrorMessage, isNotFound, isRetryable } from '@/lib/api/errors';
import { motionTier } from '@/lib/appearance';
import { getAppScroller } from '@/lib/appScroller';
import { firstImageOf } from '@/lib/bbcode';
import { MEDIA_SIZES } from '@/lib/mediaSize';
import { useBackOrParent } from '@/lib/backNavigation';
import { focusLanding } from '@/lib/focusLanding';
import { containerHoldRemainingMs, hasRouteContainerExpectation, routeTransitActive } from '@/lib/pageTransit';
import { springTiming } from '@/lib/springTiming';
import { useDocumentTitle } from '@/lib/useDocumentTitle';
import { useIconToss } from '@/lib/useIconToss';
import { patchListedPost, patchThreadPage } from '@/lib/forumCache';
import {
  playForumContainerTransform,
  readForumOrigin,
  readForumPreview,
  rememberForumPreview,
  rememberForumReturn,
  warmForumTransition,
} from '@/lib/forumTransition';
import { formatCount, formatDateTime } from '@/lib/format';
import { readToken, useEscapeBack, useHashEntityId, useSession } from '@/lib/hooks';
import { useResource, SKIP } from '@/lib/resource';
import { forumThread } from '@/lib/resources';
import { useScreenStateFor } from '@/lib/screenState';
import { scrollAppToElement } from '@/lib/scrollTo';
import { searchPage } from '@/lib/searchState';
import { cn, getAssetUrl } from '@/lib/utils';
import type { ForumComment, ForumPost, ForumPostDetailResponse } from '@/lib/types/forum';

/** Writes the page of replies into the address — a replace: a page turn is not a place Back
 *  steps through (coordinator call C1), and a reload or a shared link keeps it. */
function replacePage(id: string, page: number, { keepHash = false }: { keepHash?: boolean } = {}) {
  if (window.location.pathname !== `/forum/${id}`) return;
  const params = new URLSearchParams(window.location.search);
  if (page > 1) params.set('page', String(page));
  else params.delete('page');
  const query = params.toString();
  const hash = keepHash ? window.location.hash : '';
  const href = `/forum/${id}${query ? `?${query}` : ''}${hash}`;
  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (href !== current) {
    const hashChanged = hash !== window.location.hash;
    window.history.replaceState(null, '', href);
    if (hashChanged) window.dispatchEvent(new Event('hashchange'));
  }
}

/** Maximum extra wait for cold above-the-fold embedded post images to decode before measuring
 *  and launching the opening container transform, so images fly in at their true size and layout
 *  instead of expanding from the 16rem loading placeholder at handoff. */
const MEDIA_HOLD_CAP_MS = 320;
/** Safety headroom before `CONTAINER_HOLD_MS` expires (`lib/routeCrossFadePlay.ts`) so a slow
 *  external image host never costs the opening container transform. */
const MEDIA_HOLD_MARGIN_MS = 60;

/** Shared cold-open placeholder for both the Suspense boundary and the client thread read.
 *  Carries `data-route-fallback` so `playUnderContainer` holds the originating list's still frame
 *  while the full thread arrives (up to `CONTAINER_HOLD_MS`), allowing cold opens to morph straight
 *  from the pressed row into the finished post card without flashing a loading spinner. */
function ThreadLoading() {
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col page-back-room">
      <PageLoadingIndicator size="page" indicatorSize="lg" holdFooter data-route-fallback="" label="正在加载帖子…" />
    </div>
  );
}

/**
 * A forum thread: the post, its replies, and the composer.
 *
 * **It always opens complete — both warm and cold.** Warm opens mount immediately from the cached
 * non-summary preview (`readForumPreview`); cold opens hold the originating list's still frame past
 * `app/loading.tsx` and `<ThreadLoading data-route-fallback="" />` (up to `CONTAINER_HOLD_MS`)
 * while `forumThread` lands in parallel, then morph the pressed row straight into the finished card
 * (or target reply) with zero spinner flash or height jump. Slow loads past the hold bound fade
 * calmly into `<ThreadLoading />` and reveal the arrived post without fighting a container
 * transform. **Nothing reads it ahead of intent**: a thread read counts a view on the server, so
 * there is no hover warm (the list warms on press/click) and no page prefetch on the pager.
 *
 * Every write updates what is on screen and the list the reader returns to in place
 * (`lib/forumCache.ts`) — a like, a reply, a deleted reply or post — rather than reloading.
 */
export default function ForumThreadPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<ThreadLoading />}>
      <ForumThreadContent params={params} />
    </Suspense>
  );
}

function ForumThreadContent({ params }: { params: Promise<{ id: string }> }) {
  /* The thread's id comes from this route's own `params`, never `useParams()`: that follows the
     foreground, so opening `@imageDetail/(.)pic/[id]` over a thread would otherwise replace the
     thread id with the picture's id. */
  const { id } = use(params);
  const page = searchPage(useSearchParams().get('page'));
  const router = useRouter();
  const { user, token, ready } = useSession();
  const { openAuth } = useAuthModal();
  const { confirm, confirmDialog } = useConfirm();
  const handleBack = useBackOrParent('/?tab=forum');
  const titleId = useId();
  const repliesHeadingId = useId();

  /* Only a complete (non-summary) preview stands in before the read lands: a truncated list row
     lacks the full body, embeds and height, and flying a container transform into a loading card
     would freeze a loading indicator over the post even after the real payload arrives. */
  const [preview] = useState(() => {
    const cached = readForumPreview(id);
    return cached && !cached.summary ? cached : null;
  });
  /* Signed-in state is only known after hydration; reading before it would read twice (and
     count two views). */
  const read = useResource(forumThread, ready ? { id, page, token } : SKIP, {
    keepPrevious: `thread:${id}:${token ?? ''}`,
  });
  const data = read.data;
  const post: ForumPost | null = data?.post ?? preview;
  const failed = read.error !== undefined;
  const notFound = failed && isNotFound(read.error);

  /* Warm the container-transform playback chunk while reading the thread so a swipe-back from a
     cold or direct load never misses `playForumReturn` on the return's first frame. */
  useEffect(() => {
    warmForumTransition();
  }, []);

  /* Once the full thread lands, replace any summary list preview so navigating to `/edit` opens
     the composer immediately with the complete body and shared groups. */
  useEffect(() => {
    if (data?.post && !data.post.summary) rememberForumPreview(data.post);
  }, [data?.post]);

  const myId = Number(user?.id);
  const staff = typeof user?.role === 'string' && FORUM_STAFF_ROLES.has(user.role);
  const own = post !== null && Number.isSafeInteger(myId) && myId > 0 && post.user_id === myId;

  /* The composer's state that the screen needs: whether it holds anything (Esc stands down), and
     which reply it answers — kept per thread for the session, beside the words themselves. */
  const [composerDirty, setComposerDirty] = useState(false);
  const [replyTo, setReplyTo] = useScreenStateFor<ReplyTarget | null>('forum-reply-to', id, null);
  const [focusRequest, setFocusRequest] = useState(0);
  useEscapeBack(handleBack, !composerDirty && replyTo === null);

  useDocumentTitle(post?.title ? `${post.title} - PicPony` : null);

  const targetReplyId = useHashEntityId('reply-', `/forum/${id}`);
  const targetReplyNodeRef = useRef<{ id: number; node: HTMLElement } | null>(null);

  /* ----- the container transform ----------------------------------------------------------- */

  const cardNodeRef = useRef<HTMLElement | null>(null);
  const flightStopRef = useRef<(() => void) | null>(null);
  const [mediaSettledFor, setMediaSettledFor] = useState<string | null>(null);

  const hasCard = post !== null && !notFound;
  const mediaKey = hasCard ? `${id}:${post.id}` : null;
  const originForHold = hasCard ? readForumOrigin(id) : null;
  const mayHaveBodyImages = hasCard && post.category !== 'taggroups' && firstImageOf(post.content) !== null;
  const canHoldMedia =
    hasRouteContainerExpectation(`/forum/${id}`) || containerHoldRemainingMs() > MEDIA_HOLD_MARGIN_MS;
  /* When a post with embedded BBCode images mounts during an active route container hold, keep
     `data-route-fallback` alive briefly while above-the-fold `img[data-loading]` pictures decode
     (strictly capped before `CONTAINER_HOLD_MS` expires). Once settled, the card has its true
     height and natural image sizes before `playForumContainerTransform` measures and clones it. */
  const holdingMedia =
    mediaKey !== null &&
    mediaSettledFor !== mediaKey &&
    mayHaveBodyImages &&
    originForHold !== null &&
    originForHold.replyId === undefined &&
    canHoldMedia;
  const holdingMediaRef = useRef(holdingMedia);
  useLayoutEffect(() => {
    holdingMediaRef.current = holdingMedia;
  }, [holdingMedia]);

  /* `cardRef` owns the live card element and records the return origin strictly on unmount (never
     when media settles while staying on the thread). Launching the opening transform lives in the
     layout effect below so it can wait for cold above-the-fold body images without unmounting. */
  const cardRef = useCallback(
    (card: HTMLElement | null) => {
      cardNodeRef.current = card;
      if (!card) return;
      return () => {
        if (cardNodeRef.current === card) cardNodeRef.current = null;
        const stop = flightStopRef.current;
        flightStopRef.current = null;
        if (holdingMediaRef.current) {
          stop?.();
          return;
        }
        const reply = targetReplyNodeRef.current;
        if (reply && reply.node.isConnected) {
          const rect = reply.node.getBoundingClientRect();
          const view = getAppScroller()?.getBoundingClientRect();
          const viewTop = view ? view.top : 0;
          const viewBottom = view ? view.bottom : window.innerHeight;
          if (rect.top < viewBottom && rect.bottom > viewTop) {
            rememberForumReturn(id, reply.node, { replyId: reply.id });
            stop?.();
            return;
          }
        }
        rememberForumReturn(id, card);
        stop?.();
      };
    },
    [id],
  );

  useLayoutEffect(() => {
    if (!holdingMedia || !mediaKey) return;
    const card = cardNodeRef.current;
    if (!card) {
      queueMicrotask(() => setMediaSettledFor(mediaKey));
      return;
    }
    const hasVisibleLoadingImage = () => {
      const view = getAppScroller()?.getBoundingClientRect();
      const viewBottom = view ? view.bottom : window.innerHeight;
      for (const img of card.querySelectorAll<HTMLImageElement>('img[data-loading]')) {
        if (img.complete) continue;
        const rect = img.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0 && rect.top < viewBottom) return true;
      }
      return false;
    };
    let cancelled = false;
    let timer = 0;
    const settle = () => {
      if (cancelled) return;
      cancelled = true;
      observer.disconnect();
      window.clearTimeout(timer);
      setMediaSettledFor(mediaKey);
    };
    /* Observe `BBCodeRenderer` removing `data-loading` on `load`/`error` so layout already reflects
       every settled image's natural size before we re-check what remains above the fold. */
    const observer = new MutationObserver(() => {
      if (!hasVisibleLoadingImage()) settle();
    });
    observer.observe(card, { attributes: true, attributeFilter: ['data-loading'], subtree: true });
    /* Run on the post-commit microtask so sibling `RouteCrossFade.componentDidUpdate` has already
       armed `data-route-transit` and `containerHoldUntil` on warm/prefetched initial mounts. */
    queueMicrotask(() => {
      if (cancelled) return;
      if (!card.isConnected || !routeTransitActive(card) || !hasVisibleLoadingImage()) {
        settle();
        return;
      }
      const remaining = containerHoldRemainingMs();
      const budget = Math.min(MEDIA_HOLD_CAP_MS, Math.max(0, remaining - MEDIA_HOLD_MARGIN_MS));
      if (budget <= 0) {
        settle();
        return;
      }
      timer = window.setTimeout(settle, budget);
    });
    return () => {
      cancelled = true;
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [holdingMedia, mediaKey]);

  /* Runs in the commit before paint once `<Card>` is mounted and any bounded cold-image hold has
     released, so the card is hidden before a frame of it paints and the pressed row morphs directly
     into its final size and decoded pictures. */
  useLayoutEffect(() => {
    if (!hasCard || holdingMedia || !mediaKey) return;
    const card = cardNodeRef.current;
    if (!card) return;
    const origin = readForumOrigin(id);
    if (!origin || origin.replyId !== undefined) return;
    const stop = playForumContainerTransform(card, origin);
    flightStopRef.current = stop;
    return () => {
      if (flightStopRef.current === stop) flightStopRef.current = null;
      stop();
    };
  }, [hasCard, holdingMedia, id, mediaKey]);

  const targetReplyRef = useCallback(
    (row: HTMLElement | null) => {
      if (!row || targetReplyId === null) return;
      const current = { id: targetReplyId, node: row };
      targetReplyNodeRef.current = current;
      const origin = readForumOrigin(id);
      const stop = origin && origin.replyId === targetReplyId ? playForumContainerTransform(row, origin) : null;
      return () => {
        if (targetReplyNodeRef.current === current) targetReplyNodeRef.current = null;
        stop?.();
      };
    },
    [id, targetReplyId],
  );

  /* Calm arrival fade when the thread renders after `<ThreadLoading />` was visibly shown (direct
     cold load or a slow fetch past `CONTAINER_HOLD_MS`). Skipped while `data-route-transit` owns
     the page so it never stacks with `playUnderContainer` or the container transform. */
  const contentRef = useCallback(
    (el: HTMLDivElement | null) => {
      if (!el || preview || routeTransitActive(el)) return;
      if (motionTier('page') === 'off') return;
      const anim = el.animate([{ opacity: 0 }, { opacity: 1 }], springTiming('defaultEffects', 'page'));
      return () => anim.cancel();
    },
    [preview],
  );

  /* ----- like ------------------------------------------------------------------------------ */

  /* Optimistic, and the screen's own for the thread's life — it survives a page turn — until the
     server answers; a failure puts it back and says why (R6-039). */
  const [likeLocal, setLikeLocal] = useState<{ liked: boolean; count: number } | null>(null);
  const likeBusy = useRef(false);
  /* The button reports the request, not only its optimistic result: a press that is still in
     flight wears the busy glyph, the way the share button beside it does. */
  const [likePending, setLikePending] = useState(false);
  /* The thread whose like the user pressed on: the fill plays for that press only, never for a
     thread that loads already liked. */
  const [likeFillFor, setLikeFillFor] = useState<typeof id | null>(null);
  const { ref: likeButtonRef, toss: tossLikeIcon } = useIconToss(id);
  const liked = likeLocal?.liked ?? post?.is_liked ?? false;
  const likeCount = likeLocal?.count ?? post?.like_count ?? 0;

  const toggleLike = () => {
    if (!post) return;
    const session = readToken();
    if (!session) {
      openAuth('login');
      return;
    }
    if (likeBusy.current) return;
    const before = { liked, count: likeCount };
    const cancelToss = liked ? tossLikeIcon() : undefined;
    likeBusy.current = true;
    setLikePending(true);
    /* Cleared on an unlike, so a failed unlike putting the filled thumb back is not a press. */
    setLikeFillFor(liked ? null : id);
    setLikeLocal({ liked: !liked, count: Math.max(0, likeCount + (liked ? -1 : 1)) });
    void sendLike(session, post.id, !before.liked).then((outcome) => {
      likeBusy.current = false;
      setLikePending(false);
      if (readToken() !== session || !outcome.ok || outcome.liked) cancelToss?.();
      if (readToken() !== session) return;
      if (!outcome.ok) {
        setLikeLocal(before);
        showToast(outcome.message, 'error');
        return;
      }
      const patch = { is_liked: outcome.liked, like_count: outcome.count };
      setLikeLocal({ liked: outcome.liked, count: outcome.count });
      patchThreadPage({ id, page, token: session }, (previous) => ({
        ...previous,
        post: { ...previous.post, ...patch },
      }));
      patchListedPost(post.id, patch);
    });
  };

  /* ----- share ----------------------------------------------------------------------------- */

  const shareButtonRef = useRef<HTMLButtonElement>(null);
  const [shareMenu, setShareMenu] = useState<{ native: boolean } | null>(null);
  const [sharing, setSharing] = useState(false);
  const shareItems: MenuAction[] = [
    { value: 'copy', label: '复制链接', icon: <MdLink /> },
    ...(shareMenu?.native ? [{ value: 'native', label: '分享到其他应用', icon: <MdIosShare /> }] : []),
  ];
  const onShareSelect = (value: string) => {
    setShareMenu(null);
    if (!post) return;
    setSharing(true);
    const done = () => setSharing(false);
    const run = value === 'native' ? sharePostNatively(post, readToken()) : copyPostLink(post, readToken());
    void run.then(done, done);
  };

  /* ----- edit / delete the post ------------------------------------------------------------ */

  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [deletingPost, setDeletingPost] = useState(false);
  /* The original front end's rule: the author edits; the author or staff delete. */
  const moreItems: MenuAction[] = [
    ...(own ? [{ value: 'edit', label: '编辑', icon: <MdEdit /> }] : []),
    ...(own || staff ? [{ value: 'delete', label: '删除', icon: <MdDeleteOutline />, destructive: true }] : []),
  ];

  const deletePost = async () => {
    const session = readToken();
    if (!session || !post) return;
    const ok = await confirm({
      title: '确认删除',
      message: '确定要删除此帖子吗？',
      tone: 'danger',
    });
    if (!ok) return;
    setDeletingPost(true);
    const outcome = await removePost(session, post.id);
    setDeletingPost(false);
    if (readToken() !== session) return;
    if (!outcome.ok) {
      showToast(outcome.message, 'error');
      return;
    }
    patchListedPost(post.id, null);
    showToast('已删除帖子', 'success');
    handleBack();
  };

  const onMoreSelect = (value: string) => {
    setMoreOpen(false);
    if (value === 'edit') router.push(`/forum/${id}/edit`, { scroll: false });
    else if (value === 'delete') void deletePost();
  };

  /* ----- replies --------------------------------------------------------------------------- */

  const [deletingReply, setDeletingReply] = useState<number | null>(null);
  const pendingFocus = useRef<number | null>(null);

  const changePage = useCallback(
    (next: number) => {
      replacePage(id, next);
    },
    [id],
  );

  const onReply = useCallback(
    (comment: ForumComment) => {
      if (!readToken()) {
        openAuth('login');
        return;
      }
      setReplyTo({
        commentId: comment.id,
        userId: comment.user_id,
        username: comment.username,
        content: comment.content,
      });
      setFocusRequest((n) => n + 1);
    },
    [openAuth, setReplyTo],
  );

  const canDeleteReply = useCallback(
    (comment: ForumComment) => staff || (Number.isSafeInteger(myId) && myId > 0 && comment.user_id === myId),
    [staff, myId],
  );

  const deleteReply = useCallback(
    async (comment: ForumComment) => {
      const session = readToken();
      if (!session) return;
      const ok = await confirm({
        title: '确认删除',
        message: '确定要删除此回复吗？',
        tone: 'danger',
      });
      if (!ok) return;
      setDeletingReply(comment.id);
      const outcome = await removeComment(session, comment.id);
      setDeletingReply((current) => (current === comment.id ? null : current));
      if (readToken() !== session) return;
      if (!outcome.ok) {
        showToast(outcome.message, 'error');
        return;
      }
      showToast('已删除回复', 'success');
      let replies: number | null = null;
      patchThreadPage({ id, page, token: session }, (previous) => {
        const comments = previous.comments.filter((row) => row.id !== comment.id);
        const total = Math.max(0, previous.total_comments - (previous.comments.length - comments.length));
        replies = total;
        return {
          ...previous,
          comments,
          total_comments: total,
          post: { ...previous.post, reply_count: total },
        };
      });
      if (replies !== null) patchListedPost(Number(id), { reply_count: replies });
    },
    [confirm, id, page],
  );

  /* Sent: the last page as it now stands is written under its own key, the address follows it,
     and the new reply — the newest of the viewer's on that page — takes focus and the view. */
  const onSent = useCallback(
    (last: ForumPostDetailResponse | null, session: string) => {
      if (!last) {
        read.refresh();
        return;
      }
      forumThread.write({ id, page: last.page, token: session }, last);
      patchListedPost(last.post.id, {
        reply_count: last.total_comments,
        updated_at: last.post.updated_at,
      });
      const viewer = Number(user?.id);
      const mine = [...last.comments].reverse().find((row) => row.user_id === viewer);
      pendingFocus.current = mine?.id ?? null;
      changePage(last.page);
    },
    [changePage, id, read, user?.id],
  );

  const landedReplyRef = useRef<string | null>(null);
  const searchedReplyRef = useRef<string | null>(null);
  const dataRef = useRef(data);

  useLayoutEffect(() => {
    dataRef.current = data;
  }, [data]);

  useLayoutEffect(() => {
    if (targetReplyId === null) {
      landedReplyRef.current = null;
      return;
    }
    if (!data) return;
    const key = `${id}:${targetReplyId}`;
    if (landedReplyRef.current === key) return;
    const row = document.getElementById(replyElementId(targetReplyId));
    if (!row) return;
    landedReplyRef.current = key;
    scrollAppToElement(row, { smooth: false, align: 'comfortable' });
    if (focusLanding(row)) return;
    /* While `playUnderContainer` holds `[data-page-content]` at `visibility: hidden` during the
       commit frame, `focus()` is ignored; retry once after the next frame reveals it. */
    const frame = requestAnimationFrame(() => {
      if (row.isConnected) focusLanding(row);
    });
    return () => cancelAnimationFrame(frame);
  }, [data, id, targetReplyId]);

  const dataPage = data?.page ?? 0;
  const dataTotalPages = data?.total_pages ?? 0;
  const hasTargetOnPage = Boolean(data && targetReplyId !== null && data.comments.some((c) => c.id === targetReplyId));

  useEffect(() => {
    if (targetReplyId === null || dataPage === 0 || dataTotalPages <= 1 || hasTargetOnPage) return;
    const key = `${id}:${targetReplyId}`;
    if (searchedReplyRef.current === key) return;
    const snapshot = dataRef.current;
    if (!snapshot) return;
    const controller = new AbortController();
    void findForumReplyPage(id, targetReplyId, snapshot, controller.signal)
      .then((found) => {
        if (controller.signal.aborted) return;
        searchedReplyRef.current = key;
        if (!found) return;
        const latest = dataRef.current ?? snapshot;
        forumThread.write(
          { id, page: found.page, token },
          {
            post: { ...latest.post, reply_count: found.total },
            comments: found.comments,
            total_comments: found.total,
            total_pages: found.totalPages,
            page: found.page,
          },
          { fresh: true },
        );
        replacePage(id, found.page, { keepHash: true });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [dataPage, dataTotalPages, hasTargetOnPage, id, targetReplyId, token]);

  useEffect(() => {
    const target = pendingFocus.current;
    if (target === null) return;
    const row = document.getElementById(replyElementId(target));
    if (!row) return;
    pendingFocus.current = null;
    row.focus({ preventScroll: true });
    scrollAppToElement(row, { offset: 88 });
  }, [data]);

  /* ----- the states ------------------------------------------------------------------------ */

  const back = <PageBack onClick={handleBack} />;

  if (!post && failed) {
    return (
      <>
        {back}
        <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col page-back-room">
          {notFound ? (
            <EmptyState
              fill
              title="帖子不存在或已被删除"
              action={
                <Button variant="tonal" onClick={handleBack}>
                  返回论坛
                </Button>
              }
            />
          ) : (
            <ErrorRetry
              fill
              title="帖子加载失败"
              message={apiErrorMessage(read.error)}
              onRetry={isRetryable(read.error) ? read.refresh : undefined}
            />
          )}
        </div>
      </>
    );
  }

  /* A preview whose thread has since gone: the row was read before it was deleted. */
  if (notFound) {
    return (
      <>
        {back}
        <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col page-back-room">
          <EmptyState
            fill
            title="帖子不存在或已被删除"
            action={
              <Button variant="tonal" onClick={handleBack}>
                返回论坛
              </Button>
            }
          />
        </div>
      </>
    );
  }

  if (!post) {
    return (
      <>
        {back}
        <ThreadLoading />
      </>
    );
  }

  const coverShown = post.cover_image && !post.content.includes(post.cover_image) ? post.cover_image : null;
  const total = data?.total_comments ?? post.reply_count ?? 0;

  return (
    <>
      {back}
      <div ref={contentRef} className="mx-auto w-full max-w-4xl page-back-room">
        {holdingMedia && <span data-route-fallback="" hidden aria-hidden="true" />}
        {/* The same tone as the list row it grows out of, so the transform reads as one surface
            changing shape; a quote inside steps up from it, as it does in a reply (R6-051). */}
        <Card
          ref={cardRef}
          variant="elevated"
          padding="lg"
          className="mb-8"
          aria-labelledby={titleId}
          role="article"
          /* How the return finds this card in the route's still frame of the page. */
          data-forum-card={id}
        >
          <div>
            {(post.is_pinned || post.category !== 'discussion') && (
              <div className="mb-3 flex flex-wrap gap-1.5">
                {post.is_pinned && <PinnedBadge size="md" />}
                {post.category !== 'discussion' && <CategoryBadge category={post.category} size="md" />}
              </div>
            )}
            <div className="mb-4 flex items-start gap-2">
              <h1 id={titleId} className="min-w-0 flex-1 text-title-l text-on-surface wrap-anywhere sm:text-headline-s">
                {post.title}
              </h1>
              {moreItems.length > 0 && (
                <>
                  <IconButton
                    ref={moreButtonRef}
                    aria-label="更多操作"
                    aria-haspopup="menu"
                    aria-expanded={moreOpen}
                    loading={deletingPost}
                    icon={<MoreGlyph />}
                    onClick={() => setMoreOpen((open) => !open)}
                    className="-me-2 -mt-1 shrink-0"
                  />
                  <Menu
                    open={moreOpen}
                    onClose={() => setMoreOpen(false)}
                    anchorRef={moreButtonRef}
                    aria-label="更多操作"
                    items={moreItems}
                    onSelect={onMoreSelect}
                  />
                </>
              )}
            </div>
            <ForumAuthor
              userId={post.user_id}
              username={post.username}
              avatar={post.avatar}
              role={post.role}
              experience={post.experience}
              badges={post.badges}
              meta={
                <>
                  <time dateTime={post.created_at} className="tabular-nums">
                    {formatDateTime(post.created_at)}
                  </time>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">浏览 {formatCount(post.views)}</span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">回复 {formatCount(total)}</span>
                </>
              }
              className="mb-6"
            />
            {coverShown && (
              <div className="relative mb-6 aspect-video overflow-hidden rounded-md bg-surface-container-high sm:aspect-[2/1]">
                <FadeInImage
                  src={getAssetUrl(coverShown)}
                  alt=""
                  fill
                  eager
                  className="object-cover"
                  sizes={MEDIA_SIZES.content}
                />
              </div>
            )}
            {/* An article: `body-l`, and the rich-text rhythm follows in `em`. */}
            <div className="min-w-0 text-body-l text-on-surface wrap-anywhere">
              <ForumPostBody post={post} />
            </div>
            <div className="mt-6 flex items-center gap-1 border-t border-outline-variant pt-4">
              <IconButton
                ref={likeButtonRef}
                toggle
                selected={liked}
                selectedTone="tertiary"
                loading={likePending}
                aria-label="点赞"
                icon={
                  liked ? (
                    <MdThumbUp className={cn(likeFillFor === id && 'animate-reaction-fill')} />
                  ) : (
                    <MdOutlineThumbUp />
                  )
                }
                onClick={toggleLike}
                className="-ms-2"
              />
              <span className="min-w-6 text-label-l text-on-surface-variant tabular-nums">
                {formatCount(likeCount)}
              </span>
              <IconButton
                ref={shareButtonRef}
                aria-label="分享"
                aria-haspopup="menu"
                aria-expanded={shareMenu !== null}
                loading={sharing}
                icon={<ShareGlyph />}
                onClick={() =>
                  setShareMenu((open) => (open ? null : { native: typeof navigator.share === 'function' }))
                }
                className="ms-auto -me-2"
              />
              <Menu
                open={shareMenu !== null}
                onClose={() => setShareMenu(null)}
                anchorRef={shareButtonRef}
                aria-label="分享"
                items={shareItems}
                onSelect={onShareSelect}
              />
            </div>
          </div>
        </Card>

        {/* Below the post, nothing waits in a placeholder of a guessed height: the replies come
            with the post, and the composer with the replies, so what lands never pushes down
            something already on screen (the footer is held meanwhile). */}
        <ThreadComments
          headingId={repliesHeadingId}
          comments={data?.comments}
          total={total}
          page={data?.page ?? page}
          totalPages={data?.total_pages ?? 1}
          error={failed && (data === undefined || read.isPrevious) ? read.error : undefined}
          onRetry={read.refresh}
          onPageChange={changePage}
          canDelete={canDeleteReply}
          deletingId={deletingReply}
          onReply={onReply}
          onDelete={deleteReply}
          expected={post.reply_count}
          targetReplyId={targetReplyId}
          targetReplyRef={targetReplyRef}
        />

        {(data !== undefined || failed) && (
          <ReplyComposer
            threadId={id}
            postId={post.id}
            replyTo={replyTo}
            onCancelReply={() => setReplyTo(null)}
            onDirtyChange={setComposerDirty}
            onSent={onSent}
            focusRequest={focusRequest}
          />
        )}
      </div>
      {confirmDialog}
    </>
  );
}

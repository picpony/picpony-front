'use client';

import {
  memo,
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type RefObject,
} from 'react';
import dynamic from 'next/dynamic';
import type CommentSectionType from '@/components/CommentSection';
import type { ReplyTarget } from '@/components/CommentSection';
import ErrorRetry from '@/components/ErrorRetry';
import FollowHeight from '@/components/FollowHeight';
import TagList, {
  BATCH_SIZES,
  groupTags,
  visibleTagsOf,
  type TagSection,
  type VisibleTagLimits,
} from '@/components/TagList';
import DetailDescription from '@/components/detail/DetailDescription';
import DetailSources from '@/components/detail/DetailSources';
import { DETAIL_TAG_SECTIONS, DetailTagSection } from '@/components/detail/DetailTagSections';
import { playDetailArrival } from '@/components/detail/detailArrival';
import { apiErrorMessage, isNotFound, isRetryable } from '@/lib/api/errors';
import { LS_KEYS } from '@/lib/constants';
import { publishWhenHeroSettled } from '@/lib/hero/publish';
import {
  isImageHeroDetailDataPublishable,
  isImageHeroStepAnimating,
  subscribeImageHeroRuntime,
} from '@/lib/hero/runtime';
import { useStoredBoolean } from '@/lib/hooks';
import { prefetchImageComments } from '@/lib/imageComments';
import { sourceLinksOf } from '@/lib/imageSources';
import { scrollAppToElement } from '@/lib/scrollTo';
import { loadTagCounts } from '@/lib/tagCounts';
import { loadTagTranslations, peekTagTranslations } from '@/lib/tagTranslations';
import type { ImagePreview, PonyImage } from '@/lib/types/image';

const TagInfoModal = dynamic(() => import('@/components/TagInfoModal'), {
  ssr: false,
  loading: () => null,
});

type CommentSectionProps = Parameters<typeof CommentSectionType>[0];
type CommentSectionComponent = ComponentType<CommentSectionProps>;

let loadedCommentSection: CommentSectionComponent | null = null;
let loadingCommentSection: Promise<CommentSectionComponent> | null = null;

/**
 * Plain client `import()` loader (no `<Suspense>` 300ms fallback throttle) so `CommentSection`
 * stays out of `PicDetail`'s initial chunk and renders synchronously on `bodyTailReady` once warm.
 */
function loadCommentSection(): Promise<CommentSectionComponent> {
  if (loadedCommentSection) return Promise.resolve(loadedCommentSection);
  if (!loadingCommentSection) {
    loadingCommentSection = import('@/components/CommentSection')
      .then((mod) => {
        loadedCommentSection = mod.default;
        return mod.default;
      })
      .catch((error) => {
        loadingCommentSection = null;
        throw error;
      });
  }
  return loadingCommentSection;
}

const INITIAL_TAG_LIMIT = 24;
const INITIAL_RELATION_TAG_LIMIT = 16;

/** How long 显示更多 waits for the next batch's names before revealing it anyway. */
const SHOW_MORE_WAIT_MS = 1200;

const initialTagLimits = (imageId: number): VisibleTagLimits => ({
  imageId,
  artists: INITIAL_RELATION_TAG_LIMIT,
  ocs: INITIAL_RELATION_TAG_LIMIT,
  regular: INITIAL_TAG_LIMIT,
});

interface TagData {
  imageId: number;
  translations: Record<string, string | null>;
  counts: Record<string, number | null>;
}

const isRegularTag = (tag: string) => !tag.startsWith('artist:') && !tag.startsWith('oc:');

/**
 * Zero-hook static regular tag frame held during an in-place step swap until `playStepEnter`
 * settles, so `TagList` mounts once with the destination image's tags instead of animating
 * placeholder-to-tag `FollowHeight` expansions across a step.
 */
function StepTagPlaceholder() {
  return (
    <DetailTagSection section={DETAIL_TAG_SECTIONS[2]}>
      <div aria-hidden="true" className="flex gap-2">
        <div className="h-8 w-16 rounded-sm bg-surface-container-high pointer-coarse:my-1" />
        <div className="h-8 w-24 rounded-sm bg-surface-container-high pointer-coarse:my-1" />
      </div>
    </DetailTagSection>
  );
}

/**
 * The next batch's glossary names and counts, fetched before the batch is revealed — so its chips
 * appear with the names they keep instead of English words that change width a moment later.
 * Bounded: past `SHOW_MORE_WAIT_MS` the batch shows with what has arrived.
 */
function prepareTagBatch(
  tags: string[],
  { translations, counts }: { translations: boolean; counts: boolean },
): Promise<Omit<TagData, 'imageId'>> {
  const out: Omit<TagData, 'imageId'> = { translations: {}, counts: {} };
  const work: Promise<unknown>[] = [];
  if (translations && tags.length > 0) {
    work.push(loadTagTranslations(tags, (part) => Object.assign(out.translations, part)));
  }
  const regular = tags.filter(isRegularTag);
  if (counts && regular.length > 0) work.push(loadTagCounts(regular, (part) => Object.assign(out.counts, part)));
  const cap = new Promise<void>((resolve) => setTimeout(resolve, SHOW_MORE_WAIT_MS));
  return Promise.race([
    Promise.all(work).then(
      () => undefined,
      () => undefined,
    ),
    cap,
  ]).then(() => out);
}

export interface DetailBodyTailProps {
  imageId: number;
  image: ImagePreview;
  record: PonyImage | null;
  recordPending: boolean;
  bodyError: unknown;
  offline: boolean;
  deferredBodyReady: boolean;
  presentation: 'page' | 'overlay';
  seedTranslations: Record<string, string | null> | null;
  scrollerRef: RefObject<HTMLElement | null> | null;
  targetCommentId: number | null;
  isStepping: () => boolean;
  onRetryRecord: () => void;
  onLayeredChange: (layered: boolean) => void;
  onReplyActiveChange: (active: boolean) => void;
  cancelReplyRef: RefObject<(() => boolean) | null>;
}

/**
 * Memoized lower body of the picture detail: collapsible description/sources, tags (`TagList`),
 * lazy `CommentSection` (mounted on `bodyTailReady`, never mid-flight), and lazy `TagInfoModal`.
 * Isolating `bodyTailId`, tag translation/count updates and comment replies here keeps `PicDetail`,
 * `DetailHeader`, `DetailImage` and `DetailActionsBar` from re-rendering during tag publication
 * and tail arrival.
 */
const DetailBodyTail = memo(function DetailBodyTail({
  imageId,
  image,
  record,
  recordPending,
  bodyError,
  offline,
  deferredBodyReady,
  presentation,
  seedTranslations,
  scrollerRef,
  targetCommentId,
  isStepping,
  onRetryRecord,
  onLayeredChange,
  onReplyActiveChange,
  cancelReplyRef,
}: DetailBodyTailProps) {
  /* Keyed by image id so stepping to a neighbour keeps `bodyTailReady` false on the swap frame
     without a render-phase `setState` double-render, and waits until `isImageHeroStepAnimating()`
     clears so `CommentSection` mounts cleanly right after `playStepEnter` settles instead of
     mid-enter. Overlay opens also publish tags first and tail sections two frames later, while
     direct page loads render everything immediately for SSR/hydration. */
  const [bodyTailId, setBodyTailId] = useState<number | null>(() =>
    presentation === 'page' && deferredBodyReady ? imageId : null,
  );
  const bodyTailReady = deferredBodyReady && bodyTailId === imageId;
  /* Hold `FollowHeight` quiet across initial overlay body-tail publication and in-place step
     swaps (replacing a whole image's sections), then re-enable it one frame after `bodyTailReady`
     so late-arriving metadata (`recordPending: true -> false`), `显示更多` and `展开简介` glide
     smoothly on the layout spring. */
  const [followQuietDoneId, setFollowQuietDoneId] = useState<number | null>(() =>
    presentation === 'page' && deferredBodyReady ? imageId : null,
  );
  const followQuiet = !bodyTailReady || followQuietDoneId !== imageId;
  useEffect(() => {
    if (!bodyTailReady || followQuietDoneId === imageId) return;
    let frame = requestAnimationFrame(() => {
      frame = 0;
      setFollowQuietDoneId(imageId);
    });
    return () => {
      if (frame) cancelAnimationFrame(frame);
    };
  }, [bodyTailReady, followQuietDoneId, imageId]);
  useEffect(() => {
    if (!deferredBodyReady || bodyTailId === imageId) return;
    let cancelled = false;
    let frame = 0;
    let unsubRuntime: (() => void) | null = null;

    const cancelFrame = () => {
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
    };

    const schedule = () => {
      if (cancelled || frame) return;
      if (isImageHeroStepAnimating()) {
        if (!unsubRuntime) {
          unsubRuntime = subscribeImageHeroRuntime(() => {
            if (isImageHeroStepAnimating()) return;
            unsubRuntime?.();
            unsubRuntime = null;
            schedule();
          });
        }
        return;
      }
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (cancelled) return;
        if (isImageHeroStepAnimating()) {
          schedule();
          return;
        }
        frame = requestAnimationFrame(() => {
          frame = 0;
          if (cancelled) return;
          if (isImageHeroStepAnimating()) {
            schedule();
            return;
          }
          startTransition(() => setBodyTailId(imageId));
        });
      });
    };

    schedule();
    return () => {
      cancelled = true;
      cancelFrame();
      unsubRuntime?.();
      unsubRuntime = null;
    };
  }, [bodyTailId, deferredBodyReady, imageId]);

  /* Load `CommentSection` lazily only once body publication begins; cache at module scope so
     subsequent opens and steps mount it synchronously on `bodyTailReady`. */
  const [CommentSectionComp, setCommentSectionComp] = useState<CommentSectionComponent | null>(() =>
    presentation === 'overlay' ? loadedCommentSection : null,
  );
  useEffect(() => {
    if (!deferredBodyReady || offline || bodyError !== null) return;
    prefetchImageComments(imageId);
    if (loadedCommentSection) {
      if (CommentSectionComp !== loadedCommentSection) {
        const cached = loadedCommentSection;
        queueMicrotask(() => setCommentSectionComp(() => cached));
      }
      return;
    }
    let cancelled = false;
    void loadCommentSection().then(
      (comp) => {
        if (!cancelled) setCommentSectionComp(() => comp);
      },
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [CommentSectionComp, bodyError, deferredBodyReady, imageId, offline]);

  // ---- Tags: glossary names and counts ----
  const showTagCounts = useStoredBoolean(LS_KEYS.showTagCounts);
  const showChineseTags = useStoredBoolean(LS_KEYS.showChineseTags, true);
  const tags = image.tags;
  const [visibleTags, setVisibleTags] = useState<VisibleTagLimits>(() => initialTagLimits(imageId));
  const visibleTagLimits = visibleTags.imageId === imageId ? visibleTags : initialTagLimits(imageId);
  /* What is known when the list first renders is simply there: a direct load's names came with
     the document, an overlay's from the browser's cache (the overlay is never a hydrating pass,
     so reading the cache here cannot disagree with server HTML). The rest arrive below. */
  const [tagData, setTagData] = useState<TagData>(() => ({
    imageId,
    translations:
      presentation === 'overlay'
        ? deferredBodyReady
          ? peekTagTranslations(tags ?? [])
          : {}
        : { ...(seedTranslations ?? {}) },
    counts: {},
  }));
  const currentTagData =
    tagData.imageId === imageId
      ? tagData
      : { imageId, translations: deferredBodyReady ? peekTagTranslations(tags ?? []) : {}, counts: {} };
  if (deferredBodyReady && tagData.imageId !== imageId) setTagData(currentTagData);
  const [preparing, setPreparing] = useState<{ imageId: number; section: TagSection } | null>(null);

  const limitArtists = visibleTagLimits.artists;
  const limitOcs = visibleTagLimits.ocs;
  const limitRegular = visibleTagLimits.regular;
  useEffect(() => {
    if (!tags?.length || (!showChineseTags && !showTagCounts)) return;
    const visible = visibleTagsOf(groupTags(tags), {
      imageId,
      artists: limitArtists,
      ocs: limitOcs,
      regular: limitRegular,
    });
    let cancelled = false;
    let pending: Omit<TagData, 'imageId'> | null = null;
    let cancelPublish: (() => void) | null = null;
    /* Requested as soon as the tags are known — the flight's window included — but written to
       state only once the flight has landed: this is the largest tree on screen. */
    const collect = (kind: 'translations' | 'counts', part: Record<string, string | number | null>) => {
      if (cancelled) return;
      if (!pending) pending = { translations: {}, counts: {} };
      Object.assign(pending[kind], part);
      if (cancelPublish) return;
      cancelPublish = publishWhenHeroSettled(
        () => {
          cancelPublish = null;
          const next = pending;
          pending = null;
          if (cancelled || !next) return;
          setTagData((state) => {
            const base =
              state.imageId === imageId
                ? state
                : { imageId, translations: peekTagTranslations(tags ?? []), counts: {} };
            return {
              imageId,
              translations: Object.keys(next.translations).length
                ? { ...base.translations, ...next.translations }
                : base.translations,
              counts: Object.keys(next.counts).length ? { ...base.counts, ...next.counts } : base.counts,
            };
          });
        },
        {
          idle: false,
          canPublish: () => !isImageHeroStepAnimating() && isImageHeroDetailDataPublishable(imageId),
        },
      );
    };
    if (showChineseTags) void loadTagTranslations(visible, (part) => collect('translations', part));
    const regular = visible.filter(isRegularTag);
    if (showTagCounts && regular.length > 0) void loadTagCounts(regular, (part) => collect('counts', part));
    return () => {
      cancelled = true;
      cancelPublish?.();
    };
  }, [imageId, limitArtists, limitOcs, limitRegular, showChineseTags, showTagCounts, tags]);

  /* 显示更多: the batch's names first, then the batch — its chips appear once, as they stay. */
  const handleShowMore = (section: TagSection) => {
    if (!tags?.length || preparing?.imageId === imageId) return;
    const limits = visibleTagLimits;
    const next: VisibleTagLimits = { ...limits, [section]: limits[section] + BATCH_SIZES[section] };
    const groups = groupTags(tags);
    const shown = new Set(visibleTagsOf(groups, limits));
    const added = visibleTagsOf(groups, next).filter((tag) => !shown.has(tag));
    const targetId = imageId;
    setPreparing({ imageId: targetId, section });
    void prepareTagBatch(added, { translations: showChineseTags, counts: showTagCounts }).then((data) => {
      setPreparing((current) => (current?.imageId === targetId ? null : current));
      setTagData((state) =>
        state.imageId !== targetId
          ? state
          : {
              imageId: targetId,
              translations: { ...state.translations, ...data.translations },
              counts: { ...state.counts, ...data.counts },
            },
      );
      setVisibleTags(next);
    });
  };

  // ---- Per-image tag modal & comment reply ----
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [tagModalLatched, setTagModalLatched] = useState(false);
  if (selectedTag !== null && !tagModalLatched) setTagModalLatched(true);
  const [replyTo, setReplyTo] = useState<ReplyTarget | null>(null);
  const [stateImageId, setStateImageId] = useState(imageId);
  if (stateImageId !== imageId) {
    setStateImageId(imageId);
    setReplyTo(null);
    setSelectedTag(null);
  }
  const composerRef = useRef<HTMLDivElement>(null);

  const tagModalOpen = selectedTag !== null;
  const lastLayeredRef = useRef(false);
  useLayoutEffect(() => {
    if (lastLayeredRef.current === tagModalOpen) return;
    lastLayeredRef.current = tagModalOpen;
    onLayeredChange(tagModalOpen);
  }, [onLayeredChange, tagModalOpen]);
  useEffect(
    () => () => {
      if (lastLayeredRef.current) {
        lastLayeredRef.current = false;
        onLayeredChange(false);
      }
    },
    [onLayeredChange],
  );

  const replyActive = replyTo !== null;
  const lastReplyActiveRef = useRef(false);
  useLayoutEffect(() => {
    if (lastReplyActiveRef.current !== replyActive) {
      lastReplyActiveRef.current = replyActive;
      onReplyActiveChange(replyActive);
    }
    cancelReplyRef.current = () => {
      if (!replyActive) return false;
      setReplyTo(null);
      return true;
    };
  }, [cancelReplyRef, onReplyActiveChange, replyActive]);
  useEffect(
    () => () => {
      if (lastReplyActiveRef.current) {
        lastReplyActiveRef.current = false;
        onReplyActiveChange(false);
      }
      cancelReplyRef.current = null;
    },
    [cancelReplyRef, onReplyActiveChange],
  );

  const handleReply = useCallback(
    (target: ReplyTarget) => {
      setReplyTo(target);
      /* The overlay presentation scrolls its own container, not the app scroller. */
      scrollAppToElement(composerRef.current, {
        scroller: presentation === 'page' ? undefined : (scrollerRef?.current ?? undefined),
      });
    },
    [presentation, scrollerRef],
  );

  const handleCancelReply = useCallback(() => setReplyTo(null), []);

  // ---- Optional description & sources ----
  const detailSources = useMemo(() => sourceLinksOf(image), [image]);
  const infoReady = bodyTailReady && !recordPending;
  const hasDescription = Boolean(image.description?.trim());
  const hasInfo = infoReady && (hasDescription || detailSources.length > 0);
  const infoLayoutKey = useMemo(() => {
    if (!infoReady) return 'pending';
    let key = image.description ?? '';
    for (let i = 0; i < detailSources.length; i += 1) key += `\0${detailSources[i]}`;
    return key;
  }, [detailSources, image.description, infoReady]);

  // Fade newly published tail blocks in place. Tag rows instead use FollowHeight to move the
  // content below them; neither restarts the fixed chrome's entrance or the picture's flight.
  const canRenderComments =
    !(record === null && offline) && bodyError === null && bodyTailReady && CommentSectionComp !== null;
  const bodyContentRef = useRef<HTMLDivElement>(null);
  const bodySeenRef = useRef<{
    imageId: number;
    visible: boolean;
    blocks: WeakSet<Element>;
  } | null>(null);
  useLayoutEffect(() => {
    const root = bodyContentRef.current;
    const previous = bodySeenRef.current;
    const blocks = root ? [...root.children] : [];
    const visible = canRenderComments && root !== null;
    bodySeenRef.current = { imageId, visible, blocks: new WeakSet(blocks) };
    if (!visible || !previous || previous.imageId !== imageId || isStepping()) return;
    const fresh = previous.visible ? blocks.filter((block) => !previous.blocks.has(block)) : blocks;
    if (fresh.length > 0) playDetailArrival(fresh);
  }, [canRenderComments, imageId, isStepping]);

  return (
    <>
      <div className="flex flex-col gap-5">
        {/* Optional description/sources and tags share one wrapper so an empty `<FollowHeight>`
            adds zero height and zero flex gap between actions and the `标签` heading. */}
        <div data-follow-height-quiet={followQuiet ? '' : undefined}>
          <FollowHeight watch={infoLayoutKey} quiet={followQuiet}>
            {hasInfo && (
              <div className="space-y-5 pb-5">
                {hasDescription && <DetailDescription description={image.description} />}
                <DetailSources image={image} />
              </div>
            )}
          </FollowHeight>
          {deferredBodyReady ? (
            <TagList
              key={imageId}
              tags={image.tags}
              pending={recordPending && !image.tags?.length}
              visibleTagLimits={visibleTagLimits}
              translations={showChineseTags ? currentTagData.translations : undefined}
              counts={showTagCounts ? currentTagData.counts : undefined}
              onTagClick={setSelectedTag}
              onShowMore={handleShowMore}
              preparing={preparing?.imageId === imageId ? preparing.section : null}
            />
          ) : (
            <StepTagPlaceholder />
          )}
        </div>
        <div>
          {record === null && offline ? (
            <ErrorRetry size="inline" title="网络不可用" message="恢复后自动加载图片信息" />
          ) : bodyError !== null ? (
            <ErrorRetry
              size="inline"
              title={isNotFound(bodyError) ? '图片不存在或已被删除' : '图片信息加载失败'}
              message={isNotFound(bodyError) ? undefined : apiErrorMessage(bodyError)}
              onRetry={isRetryable(bodyError) ? onRetryRecord : undefined}
            />
          ) : (
            canRenderComments &&
            CommentSectionComp && (
              <div ref={bodyContentRef}>
                <CommentSectionComp
                  imageId={imageId}
                  derpiCount={record?.comment_count}
                  replyTo={replyTo}
                  onReply={handleReply}
                  onCancelReply={handleCancelReply}
                  composerRef={composerRef}
                  scrollerRef={presentation === 'overlay' ? scrollerRef : null}
                  targetCommentId={targetCommentId}
                  instantScrollTarget={presentation === 'page'}
                />
              </div>
            )
          )}
        </div>
      </div>
      {(tagModalLatched || selectedTag !== null) && (
        <TagInfoModal tag={selectedTag} onClose={() => setSelectedTag(null)} />
      )}
    </>
  );
});

export default DetailBodyTail;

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
import DetailTagSkeleton from '@/components/detail/DetailTagSections';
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
import {
  loadTagTranslations,
  peekTagGlossary,
  rememberTagGlossary,
  tagTranslationKey,
  type TagGlossary,
} from '@/lib/tagTranslations';
import type { ImagePreview, PonyImage } from '@/lib/types/image';
import { useGlossaryEpoch } from '@/lib/useGlossaryEpoch';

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

interface TagBatch extends TagGlossary {
  counts: Record<string, number | null>;
}

type TagData = TagBatch & { imageId: number; epoch: number };

function emptyTagBatch(): TagBatch {
  return { translations: {}, categories: {}, counts: {} };
}

const isRegularTag = (tag: string) => !tag.startsWith('artist:') && !tag.startsWith('oc:');

/**
 * Wait `frames` animation frames while no in-place step transition is animating, then invoke `run`.
 * If a step starts before the countdown completes, subscribe to Hero runtime updates and restart
 * once stepping settles.
 */
function scheduleAfterFrames(frames: number, run: () => void): () => void {
  let cancelled = false;
  let frame = 0;
  let unsubRuntime: (() => void) | null = null;

  const cancelFrame = () => {
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  };

  const step = (remaining: number) => {
    if (cancelled || frame) return;
    if (isImageHeroStepAnimating()) {
      if (!unsubRuntime) {
        unsubRuntime = subscribeImageHeroRuntime(() => {
          if (isImageHeroStepAnimating()) return;
          unsubRuntime?.();
          unsubRuntime = null;
          step(frames);
        });
      }
      return;
    }
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (cancelled) return;
      if (isImageHeroStepAnimating()) {
        step(frames);
        return;
      }
      if (remaining > 1) {
        step(remaining - 1);
        return;
      }
      run();
    });
  };

  step(frames);
  return () => {
    cancelled = true;
    cancelFrame();
    unsubRuntime?.();
    unsubRuntime = null;
  };
}

/**
 * The next batch's glossary names and counts, fetched before the batch is revealed — so its chips
 * appear with the names they keep instead of English words that change width a moment later.
 * Bounded: past `SHOW_MORE_WAIT_MS` the batch shows with what has arrived.
 */
function prepareTagBatch(
  tags: string[],
  { translations, counts }: { translations?: TagGlossary['translations']; counts: boolean },
): Promise<TagBatch> {
  const out = emptyTagBatch();
  const work: Promise<unknown>[] = [];
  // An expanded section must not replace a direct-page answer with an older browser cache entry.
  const missing = translations ? tags.filter((tag) => !Object.hasOwn(translations, tagTranslationKey(tag))) : [];
  if (missing.length) {
    work.push(
      loadTagTranslations(missing, (part, categories) => {
        Object.assign(out.translations, part);
        Object.assign(out.categories, categories);
      }),
    );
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
  seedGlossary: TagGlossary | null;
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
  seedGlossary,
  scrollerRef,
  targetCommentId,
  isStepping,
  onRetryRecord,
  onLayeredChange,
  onReplyActiveChange,
  cancelReplyRef,
}: DetailBodyTailProps) {
  /* Keyed by image id so stepping to a neighbour keeps both `tagsPublished` and `bodyTailReady`
     false on the swap frame without a render-phase `setState` double-render, and waits until
     `isImageHeroStepAnimating()` clears before advancing. On overlay mount (`deferredBodyReady`),
     `TagList` first renders for one frame in its zero-chip `pending` state so the next frame's
     `tagsPublished` flip updates it in place and springs all three tag sections via `FollowHeight`,
     followed two frames later by `bodyTailReady` for optional description/sources and comments.
     Direct page loads render everything immediately for SSR/hydration. */
  const [tagsPublishedId, setTagsPublishedId] = useState<number | null>(() =>
    presentation === 'page' && deferredBodyReady ? imageId : null,
  );
  const tagsPublished = deferredBodyReady && tagsPublishedId === imageId;
  const [bodyTailId, setBodyTailId] = useState<number | null>(() =>
    presentation === 'page' && deferredBodyReady ? imageId : null,
  );
  const bodyTailReady = tagsPublished && bodyTailId === imageId;
  useEffect(() => {
    if (!deferredBodyReady || tagsPublishedId === imageId) return;
    return scheduleAfterFrames(1, () => startTransition(() => setTagsPublishedId(imageId)));
  }, [deferredBodyReady, imageId, tagsPublishedId]);
  useEffect(() => {
    if (!tagsPublished || bodyTailId === imageId) return;
    return scheduleAfterFrames(2, () => startTransition(() => setBodyTailId(imageId)));
  }, [bodyTailId, imageId, tagsPublished]);

  /* Load `CommentSection` lazily only once body publication begins; cache at module scope so
     subsequent opens and steps mount it synchronously on `bodyTailReady`. */
  const [CommentSectionComp, setCommentSectionComp] = useState<CommentSectionComponent | null>(() =>
    presentation === 'overlay' ? loadedCommentSection : null,
  );
  useEffect(() => {
    if (!deferredBodyReady || offline || bodyError !== null) return;
    prefetchImageComments(imageId);
    let cancelled = false;
    if (loadedCommentSection) {
      if (CommentSectionComp !== loadedCommentSection) {
        const cached = loadedCommentSection;
        queueMicrotask(() => {
          if (!cancelled) setCommentSectionComp(() => cached);
        });
      }
      return () => {
        cancelled = true;
      };
    }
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
  const glossaryEpoch = useGlossaryEpoch(Boolean(tags?.length));
  const [visibleTags, setVisibleTags] = useState<VisibleTagLimits>(() => initialTagLimits(imageId));
  const visibleTagLimits = visibleTags.imageId === imageId ? visibleTags : initialTagLimits(imageId);
  /* What is known when the list first renders is simply there: a direct load's names came with
     the document, an overlay's from the browser's cache (the overlay is never a hydrating pass,
     so reading the cache here cannot disagree with server HTML). The rest arrive below. */
  const [tagData, setTagData] = useState<TagData>(() => ({
    imageId,
    epoch: glossaryEpoch,
    ...emptyTagBatch(),
    ...(presentation === 'page' ? seedGlossary : deferredBodyReady && peekTagGlossary(tags ?? [])),
  }));
  const currentTagData =
    tagData.imageId === imageId && tagData.epoch === glossaryEpoch
      ? tagData
      : {
          imageId,
          epoch: glossaryEpoch,
          ...emptyTagBatch(),
          ...(deferredBodyReady && peekTagGlossary(tags ?? [])),
          counts: tagData.imageId === imageId ? tagData.counts : {},
        };
  if (deferredBodyReady && currentTagData !== tagData) setTagData(currentTagData);
  const [preparing, setPreparing] = useState<{ imageId: number; section: TagSection } | null>(null);

  const limitArtists = visibleTagLimits.artists;
  const limitOcs = visibleTagLimits.ocs;
  const limitRegular = visibleTagLimits.regular;
  useEffect(() => {
    if (!tags?.length) return;
    // Seed before dispatching any batches. A newer local answer wins even on a direct visit.
    if (seedGlossary && glossaryEpoch === 0) rememberTagGlossary(seedGlossary);
    // The last tag can be the first character. Rank all regular tags, but keep artist/OC names
    // and the separate, rate-limited count lookup scoped to the rows that will be shown.
    const groups = groupTags(tags);
    const lookup = showChineseTags
      ? visibleTagsOf(groups, { imageId, artists: limitArtists, ocs: limitOcs, regular: tags.length })
      : groups.regularTags;
    let cancelled = false;
    let pending: TagBatch | null = null;
    let cancelPublish: (() => void) | null = null;
    /* Requested as soon as the tags are known — the flight's window included — but written to
       state only once the flight has landed: this is the largest tree on screen. */
    const collect = (part: Partial<TagBatch>) => {
      if (cancelled) return;
      if (!pending) pending = emptyTagBatch();
      Object.assign(pending.translations, part.translations);
      Object.assign(pending.categories, part.categories);
      Object.assign(pending.counts, part.counts);
      if (cancelPublish) return;
      cancelPublish = publishWhenHeroSettled(
        () => {
          cancelPublish = null;
          const next = pending;
          pending = null;
          if (cancelled || !next) return;
          setTagData((state) => {
            if (state.imageId !== imageId || state.epoch !== glossaryEpoch) return state;
            const keys = Object.keys(next.translations);
            const categories = keys.length ? { ...state.categories } : state.categories;
            for (const key of keys) {
              if (next.categories[key]) categories[key] = next.categories[key];
              else delete categories[key];
            }
            return {
              ...state,
              translations: keys.length ? { ...state.translations, ...next.translations } : state.translations,
              categories,
              counts: Object.keys(next.counts).length ? { ...state.counts, ...next.counts } : state.counts,
            };
          });
        },
        {
          idle: false,
          canPublish: () => !isImageHeroStepAnimating() && isImageHeroDetailDataPublishable(imageId),
        },
      );
    };
    const known: TagGlossary['categories'] = {};
    const glossary = lookup.length
      ? loadTagTranslations(lookup, (translations, categories) => {
          Object.assign(known, categories);
          collect({ translations, categories });
        })
      : null;
    if (showTagCounts && groups.regularTags.length) {
      // A slow glossary must not delay cached counts past the chip layout window. Only a
      // truncated list needs to know the final ranking before spending a count request.
      const readCounts = (visible: string[]) => {
        if (!cancelled) void loadTagCounts(visible, (counts) => collect({ counts }));
      };
      if (groups.regularTags.length <= limitRegular) readCounts(groups.regularTags);
      else {
        const readRanked = () => readCounts(groupTags(tags, known).regularTags.slice(0, limitRegular));
        if (glossary) void glossary.then(readRanked);
        else readRanked();
      }
    }
    return () => {
      cancelled = true;
      cancelPublish?.();
    };
  }, [
    imageId,
    limitArtists,
    limitOcs,
    limitRegular,
    seedGlossary,
    showChineseTags,
    showTagCounts,
    tags,
    glossaryEpoch,
  ]);

  /* 显示更多: the batch's names first, then the batch — its chips appear once, as they stay. */
  const handleShowMore = (section: TagSection) => {
    if (!tags?.length || preparing?.imageId === imageId) return;
    const limits = visibleTagLimits;
    const next: VisibleTagLimits = { ...limits, [section]: limits[section] + BATCH_SIZES[section] };
    const groups = groupTags(tags, currentTagData.categories);
    const shown = new Set(visibleTagsOf(groups, limits));
    const added = visibleTagsOf(groups, next).filter((tag) => !shown.has(tag));
    const targetId = imageId;
    setPreparing({ imageId: targetId, section });
    void prepareTagBatch(added, {
      translations: showChineseTags ? currentTagData.translations : undefined,
      counts: showTagCounts,
    }).then((data) => {
      setPreparing((current) => (current?.imageId === targetId ? null : current));
      setTagData((state) =>
        state.imageId !== targetId || state.epoch !== glossaryEpoch
          ? state
          : {
              ...state,
              translations: { ...state.translations, ...data.translations },
              categories: { ...state.categories, ...data.categories },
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

  // Fade newly published tags, info and comment blocks in place alongside FollowHeight expansion;
  // persistent `<h2>标签</h2>` stays untouched, and neither restarts the fixed chrome or flight.
  const tagsPending = !tagsPublished || (recordPending && !image.tags?.length);
  const tagsRootRef = useRef<HTMLDivElement>(null);
  const tagsSeenRef = useRef<{ imageId: number; pending: boolean } | null>(null);
  useLayoutEffect(() => {
    const root = tagsRootRef.current;
    const previous = tagsSeenRef.current;
    const pending = !deferredBodyReady || tagsPending;
    tagsSeenRef.current = { imageId, pending };
    if (pending || !root || !previous || previous.imageId !== imageId || !previous.pending || isStepping()) return;
    const blocks = [...root.querySelectorAll<HTMLElement>('[data-image-detail-tag-arrival]')];
    if (blocks.length > 0) playDetailArrival(blocks);
  }, [deferredBodyReady, imageId, isStepping, tagsPending]);

  const infoContentRef = useRef<HTMLDivElement>(null);
  const infoSeenRef = useRef<{ imageId: number; visible: boolean } | null>(null);
  useLayoutEffect(() => {
    const node = infoContentRef.current;
    const previous = infoSeenRef.current;
    const visible = hasInfo && node !== null;
    infoSeenRef.current = { imageId, visible };
    if (!visible || !previous || previous.imageId !== imageId || previous.visible || isStepping()) return;
    playDetailArrival([node]);
  }, [hasInfo, imageId, isStepping]);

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
        <div>
          <FollowHeight watch={infoLayoutKey}>
            {hasInfo && (
              <div ref={infoContentRef} className="space-y-5 pb-5">
                {hasDescription && <DetailDescription description={image.description} />}
                <DetailSources image={image} />
              </div>
            )}
          </FollowHeight>
          <div ref={tagsRootRef}>
            {deferredBodyReady ? (
              <TagList
                key={imageId}
                tags={tagsPublished ? image.tags : undefined}
                pending={tagsPending}
                glossaryEpoch={glossaryEpoch}
                visibleTagLimits={visibleTagLimits}
                translations={showChineseTags ? currentTagData.translations : undefined}
                categories={currentTagData.categories}
                counts={showTagCounts ? currentTagData.counts : undefined}
                onTagClick={setSelectedTag}
                onShowMore={handleShowMore}
                preparing={preparing?.imageId === imageId ? preparing.section : null}
              />
            ) : (
              <DetailTagSkeleton />
            )}
          </div>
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

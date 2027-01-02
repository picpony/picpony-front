'use client';

import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type Dispatch, type SetStateAction } from 'react';
import PicLightbox from '@/components/PicLightbox';
import OriginalPreview from '@/components/detail/OriginalPreview';
import { lightboxSlide } from '@/components/lightboxSlide';
import { SLIDESHOW_LOOKAHEAD } from '@/components/LightboxSlideshow';
import { showToast } from '@/components/Toast';
import { apiErrorMessage, isNotFound } from '@/lib/api/errors';
import { peekImageDetail, prefetchImageDetail } from '@/lib/detail';
import type { DetailAccessCheck } from '@/lib/detailAccess';
import type { ParallelOriginal } from '@/lib/download';
import {
  activeImageSequence,
  stepImageSequence,
  subscribeImageSequence,
  useImageNeighbours,
  type ImageSequenceSource,
} from '@/lib/imageSequence';
import { isAnimatedImage } from '@/lib/mediaSize';
import { useSlideshowImageSize } from '@/lib/mediaSizeStore';
import { speculationAllowed } from '@/lib/resource';
import { useSpoilerMatch } from '@/lib/spoilers';
import type { ImagePreview } from '@/lib/types/image';

interface DetailLightboxProps {
  image: ImagePreview;
  checkAccess: DetailAccessCheck;
  originalSrc?: string;
  transfer?: ParallelOriginal | null;
  translated: string | null;
  close: () => void;
  slideshow: boolean;
  onDownload: () => void;
}

// Like stepImageSequence, bound consecutive reads that produce no displayable items.
const MAX_SKIPPED_BATCHES = 4;

// Keep the cursor for deleted history items without inventing media or showing a slide.
type SlideRow = ImagePreview | { id: number; missing: true; tags?: never };

// Read only contiguous rows. History, unlike a grid, has IDs but no full-size media URLs.
function adjacentRows(source: ImageSequenceSource, from: number, direction: 1 | -1) {
  const ids = source.ids();
  const rows: ImagePreview[] = [];
  const index = ids.indexOf(from);
  if (index < 0) return rows;
  for (let i = index + direction; i >= 0 && i < ids.length; i += direction) {
    const row = source.preview?.(ids[i]);
    if (!row) break;
    rows.push(row);
  }
  return rows;
}

async function extendWindow(source: ImageSequenceSource, from: number, direction: 1 | -1): Promise<SlideRow[]> {
  const id = await stepImageSequence(from, direction);
  if (id === null || activeImageSequence() !== source) return [];
  try {
    const row = source.preview?.(id) ?? peekImageDetail(id)?.image ?? (await prefetchImageDetail(id)).image;
    return [row, ...adjacentRows(source, id, direction)];
  } catch (error) {
    if (isNotFound(error)) return [{ id, missing: true }];
    throw error;
  }
}

function useWindowEdge(
  source: ImageSequenceSource | null,
  direction: 1 | -1,
  edge: number,
  visibleEdge: number | undefined,
  near: boolean,
  setRows: Dispatch<SetStateAction<SlideRow[]>>,
) {
  const neighbours = useImageNeighbours(edge);
  const [stopped, setStopped] = useState(false);
  const more =
    !stopped &&
    (direction === 1
      ? neighbours.next !== null || neighbours.canLoadNext
      : neighbours.previous !== null || neighbours.canLoadPrevious);
  const attempts = useRef({ id: visibleEdge, count: 0 });
  useEffect(() => {
    if (!source || !more || !near || source !== activeImageSequence()) return;
    // Bound runs of pages entirely withheld by spoiler settings.
    if (attempts.current.id !== visibleEdge) attempts.current = { id: visibleEdge, count: 0 };
    if (attempts.current.count >= MAX_SKIPPED_BATCHES) {
      setStopped(true);
      return;
    }
    let cancelled = false;
    void extendWindow(source, edge, direction).then(
      (added) => {
        if (cancelled || source !== activeImageSequence()) return;
        if (!added.length) {
          setStopped(true);
          return;
        }
        attempts.current.count += 1;
        const ordered = direction === 1 ? added : added.reverse();
        setRows((rows) => (direction === 1 ? [...rows, ...ordered] : [...ordered, ...rows]));
      },
      (error: unknown) => {
        if (cancelled || source !== activeImageSequence()) return;
        setStopped(true);
        showToast(apiErrorMessage(error, '图片加载失败'), 'error');
      },
    );
    return () => {
      cancelled = true;
    };
  }, [source, more, near, edge, visibleEdge, direction, setRows]);
  return more;
}

function DetailSlideshow({ image, translated, close, checkAccess }: DetailLightboxProps) {
  const slideshowSize = useSlideshowImageSize();
  const [source] = useState(activeImageSequence);
  const active = useSyncExternalStore(subscribeImageSequence, activeImageSequence);
  const [rows, setRows] = useState<SlideRow[]>(() =>
    source ? [...adjacentRows(source, image.id, -1).reverse(), image, ...adjacentRows(source, image.id, 1)] : [image],
  );
  const [currentId, setCurrentId] = useState(image.id);
  const tags = useMemo(() => [...new Set(rows.flatMap((row) => row.tags ?? []))], [rows]);
  const spoilers = useSpoilerMatch(tags);
  const slides = useMemo(() => {
    return rows.flatMap((row) => {
      if ('missing' in row) return [];
      const origin = row.id === image.id;
      if (!origin && checkAccess(row) !== 'allowed') return [];
      if (!origin && row.tags?.some((tag) => spoilers.includes(tag))) return [];
      const slide = lightboxSlide(origin ? image : row, slideshowSize, origin ? translated : null);
      return slide ? [{ ...slide, imageId: row.id }] : [];
    });
  }, [rows, spoilers, image, translated, slideshowSize, checkAccess]);

  // The id, not a slide offset, survives prepending a page on the left. Never step the detail underneath.
  const index = slides.findIndex((slide) => slide.imageId === currentId);
  const valid = source !== null && source === active && index >= 0;
  useEffect(() => {
    if (!valid) close();
  }, [valid, close]);
  const last = slides.length - 1;
  const nearEnd = index === last || (last - index <= SLIDESHOW_LOOKAHEAD && speculationAllowed());
  const hasEarlierSlides = useWindowEdge(source, -1, rows[0].id, slides[0]?.imageId, valid && index === 0, setRows);
  const hasMoreSlides = useWindowEdge(
    source,
    1,
    rows[rows.length - 1].id,
    slides[last]?.imageId,
    valid && nearEnd,
    setRows,
  );
  return valid ? (
    <PicLightbox
      open
      slideshow
      close={close}
      slides={slides}
      index={index}
      onView={(next) => setCurrentId(slides[next].imageId)}
      hasEarlierSlides={hasEarlierSlides}
      hasMoreSlides={hasMoreSlides}
    />
  ) : null;
}

function SingleImage(props: DetailLightboxProps) {
  const transfer = props.translated ? null : props.transfer;
  const [loaded, setLoaded] = useState<{ transfer: ParallelOriginal; src: string | null } | null>(null);
  useEffect(() => {
    if (!transfer) return;
    let live = true;
    let src: string | null = null;
    void transfer.result.then((source) => {
      if (!live || typeof source === 'string') return; // PicDetail owns the native preload and URL.
      try {
        if (source) src = URL.createObjectURL(source);
      } catch {
        // A failed shared transfer must not restart as a native image.
      }
      setLoaded({ transfer, src });
    });
    return () => {
      live = false;
      if (src) URL.revokeObjectURL(src);
    };
  }, [transfer]);
  const slide = lightboxSlide(props.image, false, props.translated);
  const pending = transfer && loaded?.transfer !== transfer;
  const resolved = transfer && loaded?.transfer === transfer ? loaded.src : props.originalSrc;
  const placeholder = pending ? (
    <OriginalPreview transfer={isAnimatedImage(props.image) ? null : transfer} />
  ) : transfer && !resolved ? (
    <span className="text-body-m text-on-media" role="status">
      原图加载失败，请关闭后重试
    </span>
  ) : undefined;
  return (
    <PicLightbox
      open
      close={props.close}
      slidePlaceholder={placeholder}
      originalSrc={resolved ?? undefined}
      slides={slide ? [slide] : []}
      onDownload={props.onDownload}
    />
  );
}

export default function DetailLightbox(props: DetailLightboxProps) {
  return props.slideshow ? <DetailSlideshow {...props} /> : <SingleImage {...props} />;
}

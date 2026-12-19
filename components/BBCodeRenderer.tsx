'use client';

import { useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import dynamic from 'next/dynamic';
import { getImageProps } from 'next/image';
import { useRouter } from 'next/navigation';
import { bbcodeToSafeHtml, type RichImageAttributes } from '@/lib/bbcode';
import { forgetLoadedImageSrc, getLoadedImage, loadedImageKey, rememberLoadedImageSrc } from '@/lib/loadedImages';
import { IMAGE_QUALITY, MEDIA_SIZES } from '@/lib/mediaSize';
import { useMediaUrl } from '@/lib/mediaSizeContext';
import { directMediaUrl } from '@/lib/mediaRoute';
import { useMounted } from '@/lib/overlay';
import { useRichTextScrollbars } from '@/lib/overlayScrollbar';
import { inAppHref, isInternalHref, isPlainActivation } from '@/lib/richTextLinks';
import { cn } from '@/lib/utils';
import type { PicLightboxSlide } from '@/components/PicLightbox';

/* The viewer, whole, behind its own boundary: only a press on a picture fetches it. */
const PicLightbox = dynamic(() => import('@/components/PicLightbox'), {
  ssr: false,
  loading: () => null,
});

interface BBCodeRendererProps {
  content: string;
  className?: string;
  /** Load the first N (or all) embedded pictures eagerly instead of lazily. */
  eagerImages?: boolean | number;
}

function isOptimizableDerpi(src: string): boolean {
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' &&
    url.hostname === 'derpicdn.net' &&
    url.pathname.startsWith('/img/') &&
    !url.search &&
    !/\.gif$/i.test(url.pathname)
  );
}

function richImageCacheKey(rawSrc: string): string {
  return isOptimizableDerpi(rawSrc)
    ? loadedImageKey(rawSrc, true, { quality: IMAGE_QUALITY, sizes: MEDIA_SIZES.content })
    : loadedImageKey(rawSrc, false);
}

/**
 * A picture through the optimizer when the optimizer may fetch it — a Derpibooru image path with
 * no query (`next.config.ts` `remotePatterns`, which is the security of the optimizer and must
 * not be widened for this) — so a 2527px upload is not what a 789px column downloads. A GIF keeps
 * its own URL: the optimizer passes animations through unresized. Anything else is its own URL.
 * In development the optimizer is off and this is the same URL.
 *
 * On client-mounted renders (`mounted === true`), a picture already decoded in this session
 * reuses its winning URL and intrinsic dimensions (`lib/loadedImages.ts`), painting synchronously
 * without `data-loading` or a placeholder-to-natural size jump.
 */
function richImage(src: string, mounted: boolean, mediaUrl: (url: string) => string): RichImageAttributes {
  if (mounted) {
    const cached = getLoadedImage(richImageCacheKey(src));
    if (cached) return { src: mediaUrl(cached.src), loaded: true, width: cached.width, height: cached.height };
  }
  if (!isOptimizableDerpi(src)) return { src: mediaUrl(src) };
  const { props } = getImageProps({
    src,
    alt: '',
    fill: true,
    sizes: MEDIA_SIZES.content,
    quality: IMAGE_QUALITY,
  });
  return { src: mediaUrl(props.src), srcSet: props.srcSet, sizes: props.sizes };
}

/** The canonical raw URL matching what `richImage(src)` was called with. */
function canonicalImageSrc(img: HTMLImageElement): string {
  const attr = img.getAttribute('src') ?? '';
  if (attr.startsWith('/_next/image')) {
    return new URLSearchParams(attr.split('?')[1] ?? '').get('url') ?? attr;
  }
  return directMediaUrl(attr);
}

/** Normalised `currentSrc` for session storage (keeps same-origin URLs path-relative). */
function storedImageSrc(img: HTMLImageElement): string {
  const current = img.currentSrc || img.src;
  if (typeof window !== 'undefined' && current.startsWith(`${window.location.origin}/`)) {
    return current.slice(window.location.origin.length);
  }
  return current;
}

/** The URL a picture was written with, from an optimizer URL (`/_next/image?url=…`) or itself. */
function originalOf(img: HTMLImageElement): string {
  const src = img.getAttribute('src') ?? '';
  if (!src.startsWith('/_next/image')) return img.currentSrc || img.src;
  return new URLSearchParams(src.split('?')[1] ?? '').get('url') ?? img.src;
}

/**
 * The picture has arrived, or has definitely not: a failed optimizer read falls back to the
 * picture's own URL once, and a failed own URL says so in place — `complete` alone is true for a
 * failed picture too, so the test is `naturalWidth` (docs/design/primitives.md#loading-and-failure).
 */
function settleImage(img: HTMLImageElement, failed: boolean) {
  const key = richImageCacheKey(canonicalImageSrc(img));
  if (!failed) {
    if (key && img.naturalWidth > 0 && img.naturalHeight > 0) {
      rememberLoadedImageSrc(key, storedImageSrc(img), img.naturalWidth, img.naturalHeight);
    }
    img.removeAttribute('data-loading');
    return;
  }
  if (key) forgetLoadedImageSrc(key);
  if (img.getAttribute('src')?.startsWith('/_next/image')) {
    const original = originalOf(img);
    img.removeAttribute('srcset');
    img.removeAttribute('sizes');
    img.src = directMediaUrl(original);
    return;
  }
  const direct = directMediaUrl(img.src);
  if (direct !== img.src) {
    img.src = direct;
    return;
  }
  img.removeAttribute('data-loading');
  img.setAttribute('data-failed', '');
  img.alt = '图片加载失败';
}

/**
 * The published presentation of a BBCode text.
 *
 * Three behaviours the HTML string cannot carry, delegated from the container: a link into the
 * app navigates in place (a modified click still does what the browser does with it); a picture
 * opens the viewer on itself, with the text's other pictures beside it; and a picture holds a
 * placeholder's box until it has arrived, then fades in (globals.css).
 */
export default function BBCodeRenderer({ content, className, eagerImages }: BBCodeRendererProps) {
  const mounted = useMounted();
  const mediaUrl = useMediaUrl();
  const html = useMemo(
    () =>
      bbcodeToSafeHtml(content, {
        image: (src) => richImage(src, mounted, mediaUrl),
        zoomable: true,
        isInternal: isInternalHref,
        eagerImages,
      }),
    [content, mounted, eagerImages, mediaUrl],
  );
  const ref = useRef<HTMLDivElement>(null);
  useRichTextScrollbars(ref, html);
  const router = useRouter();
  const [viewer, setViewer] = useState<{
    slides: PicLightboxSlide[];
    index: number;
    open: boolean;
  } | null>(null);

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const onLoad = (event: Event) => {
      if (event.target instanceof HTMLImageElement && root.contains(event.target)) settleImage(event.target, false);
    };
    const onError = (event: Event) => {
      if (event.target instanceof HTMLImageElement && root.contains(event.target)) settleImage(event.target, true);
    };
    root.addEventListener('load', onLoad, true);
    root.addEventListener('error', onError, true);
    /* Synchronous before paint so cached pictures clear `data-loading` before container-transform
       geometry is measured or cloned, and a failed cached entry falls back cleanly. */
    for (const img of root.querySelectorAll<HTMLImageElement>('img')) {
      if (!img.complete) continue;
      if (img.hasAttribute('data-loading') || img.naturalWidth === 0) {
        settleImage(img, img.naturalWidth === 0);
      } else {
        const key = richImageCacheKey(canonicalImageSrc(img));
        if (key && img.naturalWidth > 0 && img.naturalHeight > 0) {
          rememberLoadedImageSrc(key, storedImageSrc(img), img.naturalWidth, img.naturalHeight);
        }
      }
    }
    return () => {
      root.removeEventListener('load', onLoad, true);
      root.removeEventListener('error', onError, true);
    };
  }, [html]);

  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target instanceof Element ? event.target : null;
    const zoom = target?.closest<HTMLButtonElement>('[data-rt-zoom]');
    if (zoom && ref.current?.contains(zoom)) {
      const buttons = [...ref.current.querySelectorAll<HTMLButtonElement>('[data-rt-zoom]')];
      const slides = buttons.map((button) => {
        const img = button.querySelector('img');
        return { src: img ? originalOf(img) : '', alt: '' };
      });
      setViewer({ slides, index: Math.max(0, buttons.indexOf(zoom)), open: true });
      return;
    }
    const link = target?.closest<HTMLAnchorElement>('a[href]');
    if (!link || !ref.current?.contains(link) || link.target || !isPlainActivation(event)) return;
    const route = inAppHref(link.getAttribute('href') ?? '', window.location.origin);
    if (!route) return;
    event.preventDefault();
    router.push(route, { scroll: false });
  };

  if (!html) return null;
  return (
    <>
      {/* The container is not a control: the delegated handler only acts on the links and
          picture buttons inside it, each a real element with its own role and keyboard path. */}
      <div
        ref={ref}
        className={cn('bbcode-content wrap-anywhere', className)}
        onClick={onClick}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {viewer && (
        <PicLightbox open={viewer.open} index={viewer.index} slides={viewer.slides} close={() => setViewer(null)} />
      )}
    </>
  );
}

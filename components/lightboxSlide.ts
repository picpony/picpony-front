import type { PicLightboxSlide } from '@/components/PicLightbox';
import { describeImage } from '@/lib/imageDescription';
import {
  imageFormatOf,
  isVideoImage,
  originalMediaSource,
  slideshowImageSource,
  type SlideshowImageSize,
} from '@/lib/mediaSize';
import type { ImagePreview } from '@/lib/types/image';
import { buildVideoSources, derpiVideoPosterUrl } from '@/lib/videoFormat';

/** A looping video owns the playback clock indefinitely. In a slideshow, offer its poster and controls instead. */
export function lightboxSlide(
  image: ImagePreview,
  slideshowSize: SlideshowImageSize | false,
  translated?: string | null,
): PicLightboxSlide | null {
  const format = imageFormatOf(image);
  const video = isVideoImage(image, format);
  const src = slideshowSize && !video ? slideshowImageSource(image, slideshowSize) : originalMediaSource(image);
  if (!src || (slideshowSize && !/^https?:\/\//.test(src))) return null;
  const dimensions = { width: image.width || undefined, height: image.height || undefined };
  if (video) {
    const sources = buildVideoSources(src, format);
    if (!sources.length) return null;
    return {
      type: 'video',
      sources,
      poster: derpiVideoPosterUrl(image) ?? undefined,
      controls: true,
      playsInline: true,
      ...(slideshowSize
        ? { ...dimensions, autoPlay: false, loop: false }
        : { autoPlay: true, loop: true, muted: true }),
    };
  }
  return {
    src: translated ?? src,
    alt: translated ? `${describeImage(image)}（译图）` : describeImage(image),
    ...dimensions,
  };
}

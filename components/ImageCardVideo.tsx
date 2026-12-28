'use client';

import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { MdPlayArrow } from '@/components/icons/common';
import { ICON } from '@/lib/icons';
import { startCardVideoPreview } from '@/lib/cardVideoPreview';
import { isScrollMoving } from '@/lib/hero/input';
import { directMediaUrl } from '@/lib/mediaRoute';
import { derpiMp4Url, supportsWebmVideo } from '@/lib/videoFormat';
import FadeInImage from './FadeInImage';

// A sweep across the grid or content scrolling beneath a stationary pointer isn't a preview.
const PREVIEW_DWELL_MS = 180;

interface VideoCardProps {
  src: string;
  poster: string | null;
  allowPreview: boolean;
  lookAhead: boolean;
  alt: string;
}

/** Idle cards own one poster, never a video, probe or metadata timeout. */
export default function ImageCardVideo({ src, poster, allowPreview, lookAhead, alt }: VideoCardProps) {
  const timer = useRef(0);
  const [preview, setPreview] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [missing, setMissing] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const active = allowPreview && preview;

  const leave = () => {
    window.clearTimeout(timer.current);
    timer.current = 0;
    setPreview(false);
    setPlaying(false);
  };

  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (!allowPreview || !src || event.pointerType === 'touch' || event.buttons || timer.current) return;
    // Keep the timer id until leave. An unavailable preview must not retry on every pointer move.
    timer.current = window.setTimeout(() => {
      if (!isScrollMoving(PREVIEW_DWELL_MS) && navigator.onLine !== false && !document.hidden) setPreview(true);
    }, PREVIEW_DWELL_MS);
  };

  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    const video = videoRef.current;
    if (!active || !video) return;
    return startCardVideoPreview(video, () => {
      setPreview(false);
      setPlaying(false);
    });
  }, [active]);

  const direct = directMediaUrl(src);
  return (
    <div className="relative size-full" onPointerMove={move} onPointerLeave={leave} onPointerCancel={leave}>
      {active && (
        <video
          ref={videoRef}
          src={supportsWebmVideo() ? direct : (derpiMp4Url(direct) ?? direct)}
          preload="none"
          muted
          playsInline
          disablePictureInPicture
          aria-hidden="true"
          tabIndex={-1}
          onPlaying={() => setPlaying(true)}
          className={`pointer-events-none absolute inset-0 z-1 size-full object-cover transition-opacity spring-default-effects ${playing ? 'opacity-100' : 'opacity-0'}`}
        />
      )}
      {poster && !missing && (
        <FadeInImage
          src={directMediaUrl(poster)}
          alt={alt}
          fill
          unoptimized
          lookAhead={lookAhead}
          singleAttempt
          fetchPriority="low"
          className="object-cover"
          draggable={false}
          onGiveUp={() => setMissing(true)}
        />
      )}
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute inset-0 flex [container-type:size] items-center justify-center transition-opacity spring-fast-effects ${playing ? 'opacity-0' : 'opacity-100'}`}
      >
        <span
          data-card-badge="center"
          className="card-video-play flex size-10 items-center justify-center rounded-full bg-media-plate text-on-media"
        >
          <MdPlayArrow size={ICON.standard} />
        </span>
      </span>
    </div>
  );
}

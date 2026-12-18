'use client';

import { useEffect, useEffectEvent, useState } from 'react';
import {
  createIcon,
  IconButton,
  useA11yContext,
  useController,
  useLightboxProps,
  useLightboxState,
  useLoseFocus,
  type RenderSlideContainerProps,
} from 'yet-another-react-lightbox';
// Keep the standard labels and callbacks, but let image readiness gate automatic steps.
import type {} from 'yet-another-react-lightbox/plugins/slideshow';
import { useDocumentVisible } from '@/lib/mascot/visibility';

export const SLIDESHOW_LOOKAHEAD = 2;

// The carousel mounts a symmetric window. Keep only one slide behind and avoid fetching
// a second video in advance. The mounted image nodes are reused on swipe, zoom and autoplay.
export function SlideshowFrame({ slide, children }: RenderSlideContainerProps) {
  const { currentIndex, slides } = useLightboxState();
  const offset = slides.indexOf(slide) - currentIndex;
  if (offset < -1 || (offset > 1 && slide.type === 'video')) return null;
  return children;
}

const PlayIcon = createIcon('Play', <path d="M8 5v14l11-7z" />);
const PauseIcon = createIcon('Pause', <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />);

async function decoded(image: HTMLImageElement | null | undefined) {
  try {
    await image?.decode();
  } catch {
    // A failed image still has a settled error state. Don't strand the show on its predecessor.
  }
}

export function SlideshowButton({
  seconds,
  exiting,
  hasMore,
}: {
  seconds: number;
  exiting: boolean;
  hasMore: boolean;
}) {
  const { currentIndex, slides } = useLightboxState();
  const { containerRef, next, focus } = useController();
  const { autoPlaying, setAutoPlaying } = useA11yContext();
  const { on } = useLightboxProps();
  const visible = useDocumentVisible();
  const [paused, setPaused] = useState(false);
  const hasNext = currentIndex + 1 < slides.length;
  const ended = !hasNext && !hasMore;
  if (ended && !paused) setPaused(true);
  const playing = !paused && !ended && !exiting && visible;
  const focusListeners = useLoseFocus(focus, ended);
  const notify = useEffectEvent((active: boolean) => {
    if (active) on.slideshowStart?.();
    else on.slideshowStop?.();
  });
  useEffect(() => {
    if (playing === autoPlaying) return;
    setAutoPlaying(playing);
    notify(playing);
  }, [playing, autoPlaying, setAutoPlaying]);

  useEffect(() => {
    if (!playing || !hasNext) return;
    // Read the actual carousel nodes. A detached Image would make a second request on a
    // no-store response, and doesn't tell us when the visible slide itself has decoded.
    const current = containerRef.current?.querySelector('.yarl__slide_current');
    const video = current?.querySelector('video');
    // Invalidate pending decodes too: a play/pause cycle can outlive the previous timer.
    let generation = 0;
    let timer: number | undefined;
    const stop = () => {
      generation += 1;
      window.clearTimeout(timer);
    };
    const start = async () => {
      stop();
      if (video && !video.paused) return;
      const turn = generation;
      await decoded(current?.querySelector('img'));
      if (turn !== generation) return;
      timer = window.setTimeout(async () => {
        await decoded(current?.nextElementSibling?.querySelector('img'));
        if (turn === generation && !document.hidden) next();
      }, seconds * 1000);
    };
    void start();
    video?.addEventListener('play', stop);
    video?.addEventListener('pause', start);
    return () => {
      stop();
      video?.removeEventListener('play', stop);
      video?.removeEventListener('pause', start);
    };
  }, [playing, hasNext, currentIndex, seconds, next, containerRef]);

  return (
    <IconButton
      label={playing ? 'Pause' : 'Play'}
      icon={playing ? PauseIcon : PlayIcon}
      disabled={ended}
      onClick={() => setPaused(!paused)}
      {...focusListeners}
    />
  );
}

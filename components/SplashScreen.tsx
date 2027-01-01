'use client';

import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { MOTION_SPEED_SCALE, entranceMode, motionTier, scaledMs } from '@/lib/appearance';
import { SPRING_MS } from '@/lib/spring';
import SplashArtwork from './SplashArtwork';

/** The CSS escape and the latest time hydration may take over, measured from the first byte. */
const INTRO_LATEST_START_MS = 2500;
/** How long the finished mark holds before the splash leaves. */
const HOLD_MS = 200;
const EXIT_HOLD_MS = Math.round(SPRING_MS.defaultEffects * MOTION_SPEED_SCALE.slow);
/**
 * Past this, a splash that mounts still opaque is not the cold load's — the stylesheet's own
 * deadline would have lifted that one long before — but one mounting into a session under way (a
 * refresh after the maintenance screen, a hot reload), and it goes before it can paint.
 */
const STALE_AFTER_MS = INTRO_LATEST_START_MS + 5000;

/** Once per document, whatever remounts. A property, not a reassigned binding, so the compiler
 *  can see the write is a callback's and not the render's. */
const splash = { ended: false };

/** Navigation start includes server time, before the splash could be seen. */
function sinceFirstByte(): number {
  const entry = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  return performance.now() - (entry?.responseStart || 0);
}

/** Two frames after the hydrating commit, not document load: the app can be used while it streams. */
function whenPagePresented(done: () => void): () => void {
  let second = 0;
  const first = requestAnimationFrame(() => {
    second = requestAnimationFrame(done);
  });
  return () => {
    cancelAnimationFrame(first);
    cancelAnimationFrame(second);
  };
}

/** CSS paints the static or animated edition before hydration; the app controls dismissal. */
export default function SplashScreen() {
  const ref = useRef<HTMLDivElement>(null);
  const [gone, setGone] = useState(splash.ended);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const now = sinceFirstByte();
    const mode = entranceMode();
    const timers: number[] = [];
    let cancelLoad = () => {};
    let leaving = false;

    function later(task: () => void, ms: number) {
      timers.push(window.setTimeout(task, ms));
    }
    const finish = () => {
      splash.ended = true;
      setGone(true);
    };
    const leave = () => {
      if (leaving) return;
      leaving = true;
      el.setAttribute('data-leaving', '');
      later(finish, EXIT_HOLD_MS);
    };

    // Read the pre-paint attributes, not the server snapshot returned by hooks during hydration.
    if (mode === 'off' || motionTier('entrance') !== 'standard' || now > STALE_AFTER_MS) {
      el.style.display = 'none';
      later(finish, 0);
    } else if (Number(getComputedStyle(el).opacity) < 1) {
      // Never restart a fade already in progress at the CSS deadline.
      later(finish, EXIT_HOLD_MS);
    } else if (now >= INTRO_LATEST_START_MS) {
      leave();
    } else {
      el.setAttribute('data-held', '');
      // Retain the original deadline even if a background tab stops presenting frames.
      later(leave, INTRO_LATEST_START_MS - now);
      if (mode === 'non-blocking') {
        // Never delay the cover fade to finish the icon fade-in.
        cancelLoad = whenPagePresented(leave);
      } else {
        // The root lift is now cancelled. Wait only for tracks still playing, never replay the
        // mark or add a second hold when hydration arrived after the artwork settled.
        const tracks = el.getAnimations({ subtree: true });
        if (!tracks.length) leave();
        else {
          void Promise.allSettled(tracks.map((track) => track.finished)).then(() => {
            if (!leaving) later(leave, scaledMs(HOLD_MS, 'entrance'));
          });
        }
      }
    }
    return () => {
      leaving = true;
      cancelLoad();
      for (const id of timers) window.clearTimeout(id);
    };
  }, []);

  if (gone) return null;
  return (
    <div
      ref={ref}
      aria-hidden="true"
      className="app-splash bg-surface fixed inset-0 z-splash items-center justify-center"
      style={{ '--app-splash-deadline': `${INTRO_LATEST_START_MS}ms` } as CSSProperties}
    >
      <SplashArtwork />
    </div>
  );
}

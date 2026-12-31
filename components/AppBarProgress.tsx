'use client';

import { useLayoutEffect, useOptimistic, useRef, useState, useSyncExternalStore } from 'react';
import { observePageNavigation } from '@/lib/appBarProgress';
import { motionTier } from '@/lib/appearance';
import { isPageLoading, subscribePageLoading } from '@/lib/pageLoadingHold';
import { MOTION_SPEED_SCALE } from '@/lib/motionPreferences';
import { COMPONENT_SPRING_MS, SPRING_MS } from '@/lib/spring';

const SHOW_AFTER_MS = 300;
const EXIT_BOUND_MS = (SPRING_MS.layout + COMPONENT_SPRING_MS.progress) * MOTION_SPEED_SCALE.slow;

interface Props {
  pathname: string;
  search: string;
  covered: boolean;
}

export default function AppBarProgress({ pathname, search, covered }: Props) {
  // Like Link's own pending status, this belongs to the router's transition. React releases
  // it on commit or interruption, including redirects and navigations without a URL change.
  const [navigating, setNavigating] = useOptimistic(false);
  useLayoutEffect(() => observePageNavigation(pathname, search, setNavigating), [pathname, search, setNavigating]);
  const loading = useSyncExternalStore(subscribePageLoading, isPageLoading, () => false);
  const waiting = navigating || (loading && !covered);
  const waitingSince = useRef<number | null>(null);
  const [pending, setPending] = useState(false);
  // Keep a fresh sheet at rest behind the outgoing colour. When waits overlap, the next
  // wave starts at the left instead of pulling the previous one back from the right edge.
  const [sheets, setSheets] = useState([0]);

  useLayoutEffect(() => {
    if (waiting) {
      if (pending) return;
      const now = performance.now();
      waitingSince.current ??= now;
      const remaining = SHOW_AFTER_MS - (now - waitingSince.current);
      const timer = window.setTimeout(() => setPending(true), Math.max(0, Math.ceil(remaining)));
      return () => clearTimeout(timer);
    }
    if (!pending && waitingSince.current === null) return;
    // A destination placeholder is observed just after the router commits. Allow that
    // handoff to keep both the original grace period and any already visible fill.
    const frame = requestAnimationFrame(() => {
      waitingSince.current = null;
      if (!pending) return;
      setPending(false);
      setSheets((ids) => [...ids, ids.at(-1)! + 1]);
    });
    return () => cancelAnimationFrame(frame);
  }, [waiting, pending]);

  // Normally each colour retires on its own transitionend. Motion off, an interrupted
  // first frame or a hidden window can leave no event to observe.
  useLayoutEffect(() => {
    if (sheets.length === 1) return;
    const bound = motionTier('feedback') === 'off' ? 0 : EXIT_BOUND_MS;
    const timer = window.setTimeout(() => setSheets([sheets.at(-1)!]), bound);
    return () => clearTimeout(timer);
  }, [sheets]);

  return (
    <span
      aria-hidden="true"
      className="app-bar-progress pointer-events-none absolute inset-0 overflow-hidden"
      data-phase={pending ? 'pending' : sheets.length > 1 ? 'finishing' : undefined}
    >
      {sheets.map((id, i) => {
        const finishing = i < sheets.length - 1;
        return (
          <span
            key={id}
            className="app-bar-wash absolute inset-0"
            data-phase={finishing ? 'finishing' : pending ? 'pending' : undefined}
            onTransitionEnd={(event) => {
              if (finishing && event.propertyName === 'opacity') setSheets((ids) => ids.filter((key) => key !== id));
            }}
          >
            <span />
          </span>
        );
      })}
    </span>
  );
}

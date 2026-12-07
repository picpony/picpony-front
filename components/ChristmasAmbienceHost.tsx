'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import dynamic from 'next/dynamic';
import { CHRISTMAS_PALETTE, useFestiveEffects, useMotionTier, usePalette } from '@/lib/appearance';
import { MEDIA } from '@/lib/constants';
import { saveDataRequested } from '@/lib/imageLoader';
import { useDocumentVisible } from '@/lib/mascot/visibility';
import { runWhenIdle } from '@/lib/utils';

const ChristmasAmbience = dynamic(() => import('./ChristmasAmbience'), {
  ssr: false,
  loading: () => null,
});

function subscribeSaveData(onStoreChange: () => void) {
  if (typeof window === 'undefined') return () => {};
  const mediaQuery = window.matchMedia?.(MEDIA.reducedData);
  mediaQuery?.addEventListener?.('change', onStoreChange);
  const connection = (navigator as Navigator & { connection?: EventTarget }).connection;
  connection?.addEventListener?.('change', onStoreChange);
  return () => {
    mediaQuery?.removeEventListener?.('change', onStoreChange);
    connection?.removeEventListener?.('change', onStoreChange);
  };
}

const useSaveData = () => useSyncExternalStore(subscribeSaveData, saveDataRequested, () => false);

/**
 * Zero-cost lazy wrapper for the Christmas winter ambience layer. Inactive palettes, disabled
 * festive effects, `off` ambient motion and Data Saver never fetch or mount the chunk; when
 * active, mounting is deferred via `runWhenIdle` so cold paint stays completely untouched.
 */
export default function ChristmasAmbienceHost() {
  const palette = usePalette();
  const festive = useFestiveEffects();
  const ambientTier = useMotionTier('ambient');
  const visible = useDocumentVisible();
  const saveData = useSaveData();
  const [idle, setIdle] = useState(false);

  const wanted = palette === CHRISTMAS_PALETTE && festive && ambientTier !== 'off' && !saveData;

  useEffect(() => {
    if (!visible || idle || !wanted) return;
    return runWhenIdle(() => setIdle(true), 1200);
  }, [visible, idle, wanted]);

  return idle && wanted ? <ChristmasAmbience reduced={ambientTier === 'reduced'} /> : null;
}

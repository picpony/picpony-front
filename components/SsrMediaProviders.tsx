'use client';

import { useSyncExternalStore, type ReactNode } from 'react';
import type { MediaSizePreferences } from '@/lib/mediaSize';
import { MediaRouteContext, MediaSizeContext } from '@/lib/mediaSizeContext';
import { mediaAccelerationEnabled, subscribeMediaRoute } from '@/lib/mediaSizeStore';
import { SpoilerTagsContext } from '@/lib/spoilerContext';

/**
 * The spoiler tags the **server** knew about when it rendered this document's cards.
 *
 * `lib/spoilers.ts` answers from `localStorage` once hydrated, and the hydrating render of every
 * cover reads this context so server HTML and the hydrating tree agree.
 */
export function SpoilerTagsProvider({ value, children }: { value: readonly string[]; children: ReactNode }) {
  return <SpoilerTagsContext.Provider value={value}>{children}</SpoilerTagsContext.Provider>;
}

/**
 * The device's gallery and detail media-size cookies as read on the server, so SSR and the
 * hydrating render select the exact same rendition before `localStorage` takes over.
 */
export function MediaSizeProvider({
  value,
  accelerated,
  children,
}: {
  value: MediaSizePreferences;
  accelerated: boolean;
  children: ReactNode;
}) {
  const enabled = useSyncExternalStore(subscribeMediaRoute, mediaAccelerationEnabled, () => accelerated);
  return (
    <MediaRouteContext.Provider value={enabled}>
      <MediaSizeContext.Provider value={value}>{children}</MediaSizeContext.Provider>
    </MediaRouteContext.Provider>
  );
}

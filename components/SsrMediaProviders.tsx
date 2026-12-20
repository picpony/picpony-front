'use client';

import { useSyncExternalStore, type ReactNode } from 'react';
import type { MediaMethod } from '@/lib/mediaRoute';
import type { MediaSizePreferences } from '@/lib/mediaSize';
import { MediaMethodContext, MediaRouteContext, MediaSizeContext } from '@/lib/mediaSizeContext';
import {
  mediaAccelerationEnabled,
  readMediaMethod,
  subscribeMediaRoute,
  subscribeMediaSize,
} from '@/lib/mediaSizeStore';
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
 * Use the server's media preferences for SSR and hydration, so the rendition and
 * delivery route agree before `localStorage` takes over.
 */
export function MediaSizeProvider({
  value,
  accelerated,
  method,
  children,
}: {
  value: MediaSizePreferences;
  accelerated: boolean;
  method: MediaMethod;
  children: ReactNode;
}) {
  const enabled = useSyncExternalStore(subscribeMediaRoute, mediaAccelerationEnabled, () => accelerated);
  const selected = useSyncExternalStore(subscribeMediaSize, readMediaMethod, () => method);
  return (
    <MediaRouteContext.Provider value={enabled}>
      <MediaMethodContext.Provider value={selected}>
        <MediaSizeContext.Provider value={value}>{children}</MediaSizeContext.Provider>
      </MediaMethodContext.Provider>
    </MediaRouteContext.Provider>
  );
}

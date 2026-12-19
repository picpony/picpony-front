'use client';

import { createContext, useContext } from 'react';
import { DEFAULT_MEDIA_SIZE_PREFERENCES, type MediaSizePreferences } from '@/lib/mediaSize';
import { mediaUrlFor } from '@/lib/mediaRoute';

/** One subscription at the root. The active value includes any site override. */
export const MediaRouteContext = createContext(true);
export const useMediaAcceleration = () => useContext(MediaRouteContext);
export const useMediaUrl = () => mediaUrlFor(useMediaAcceleration());

/** Server seed shared by the provider and the media-size store's hydrating snapshot. */
export const MediaSizeContext = createContext<MediaSizePreferences>(DEFAULT_MEDIA_SIZE_PREFERENCES);

/** The media sizes to assume during SSR and hydration, before the store reads localStorage. */
export function useSsrMediaSizes(): MediaSizePreferences {
  return useContext(MediaSizeContext);
}

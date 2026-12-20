'use client';

import { createContext, useContext } from 'react';
import { DEFAULT_MEDIA_SIZE_PREFERENCES, type MediaSizePreferences } from '@/lib/mediaSize';
import { DEFAULT_MEDIA_METHOD, mediaUrlFor, type MediaMethod } from '@/lib/mediaRoute';

/** Subscribe once at the root for the effective acceleration and method. */
export const MediaRouteContext = createContext(false);
export const MediaMethodContext = createContext<MediaMethod>(DEFAULT_MEDIA_METHOD);
export const useMediaAcceleration = () => useContext(MediaRouteContext);
export const useMediaMethod = () => useContext(MediaMethodContext);
export const useMediaUrl = () => mediaUrlFor(useMediaAcceleration(), useMediaMethod());

/** Server seed shared by the provider and the media-size store's hydrating snapshot. */
export const MediaSizeContext = createContext<MediaSizePreferences>(DEFAULT_MEDIA_SIZE_PREFERENCES);

/** The media sizes to assume during SSR and hydration, before the store reads localStorage. */
export function useSsrMediaSizes(): MediaSizePreferences {
  return useContext(MediaSizeContext);
}

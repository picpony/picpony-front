'use client';

import { createContext, useContext, useMemo } from 'react';
import { ReadonlyURLSearchParams, useSearchParams } from 'next/navigation';

const FrozenSearchParamsContext = createContext<string | null>(null);
const EMPTY_SEARCH_PARAMS = new ReadonlyURLSearchParams();

/** Serves the search params captured before a background navigation, if any, so
 *  background UI does not react to the foreground route's URL changes. `null`
 *  means "not frozen" and reads the live params. */

export function BackgroundLocationProvider({
  frozenSearch,
  children,
}: {
  frozenSearch: string | null;
  children: React.ReactNode;
}) {
  return <FrozenSearchParamsContext.Provider value={frozenSearch}>{children}</FrozenSearchParamsContext.Provider>;
}

/** Stabilizes the returned `ReadonlyURLSearchParams` reference by serialized query string so
 *  navigations that emit a fresh empty or identical instance do not churn background consumers. */
export function useBackgroundSearchParams(): ReadonlyURLSearchParams {
  const frozenSearch = useContext(FrozenSearchParamsContext);
  const liveSearchParams = useSearchParams();
  const raw = frozenSearch ?? liveSearchParams.toString();
  const search = raw.startsWith('?') ? raw.slice(1) : raw;

  return useMemo(() => (search === '' ? EMPTY_SEARCH_PARAMS : new ReadonlyURLSearchParams(search)), [search]);
}

'use client';

import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { getBrowsingSettings, readHiddenTags } from '@/lib/api/client';
import { currentBlockFilters } from '@/lib/blockFilters';
import { LS_KEYS } from '@/lib/constants';
import { backendTimeValue } from '@/lib/format';
import { readToken, useSession, useStoredBoolean } from '@/lib/hooks';
import { detailRequirement, isWithheldBy } from '@/lib/imageFilters';
import { microImageSource } from '@/lib/mediaSize';
import { SKIP, useResource } from '@/lib/resource';
import { folderCovers, sessionUser, useBrowsingFingerprint, type SessionResult } from '@/lib/resources';
import { parseBrowsingFingerprint } from '@/lib/searchQuery';
import { developerModeEnabled, gatedContentFilter } from '@/lib/settingsSync';
import type { ImagePreview, PonyImage, RestrictedDetail } from '@/lib/types/image';

type Verdict = 'allowed' | 'checking' | 'error' | 'login' | 'filtered' | 'unrated';
type DetailSubject = Pick<ImagePreview, 'tags'> | RestrictedDetail;
export type DetailAccessCheck = (subject: DetailSubject) => Verdict;

/** A cached grant cannot straddle a maintenance expiry. A fresh /me may still confirm another grant. */
function grantDeadline(session: SessionResult | undefined): number {
  if (session?.kind !== 'ok') return 0;
  const access = session.user?.developer_access;
  if (access?.active !== true || access.banned) return 0;
  if (!access.maintenance_expires_at) return Infinity;
  const expiry = backendTimeValue(access.maintenance_expires_at);
  return expiry > 0 && expiry <= session.checkedAt ? Infinity : expiry;
}

function useCurrentGrant(token: string | null, deadline: number) {
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!token || !deadline || !Number.isFinite(deadline)) return () => {};
      let timer: number;
      const check = () => {
        const remaining = deadline - Date.now();
        if (remaining > 0) {
          timer = window.setTimeout(check, Math.min(remaining, 2_147_483_647));
          return;
        }
        notify();
        sessionUser.expire({ token });
      };
      check();
      return () => window.clearTimeout(timer);
    },
    [token, deadline],
  );
  return useSyncExternalStore(
    subscribe,
    () => Date.now() < deadline,
    () => false,
  );
}

/** A cached device profile or a filter cookie is not proof of access. Use the shell's GET /me answer. */
function detailViewer(
  token: string | null,
  session: SessionResult | undefined,
  error: unknown,
  developer: boolean,
  fingerprint?: string,
): DetailAccessCheck {
  const user = session?.kind === 'ok' ? session.user : null;
  const filters = currentBlockFilters();
  const device = fingerprint ? parseBrowsingFingerprint(fingerprint) : getBrowsingSettings();
  const contentFilter = gatedContentFilter(device.contentFilter, user, developer);
  const settings = { ...device, contentFilter, hiddenTags: readHiddenTags() };

  return (subject: DetailSubject): Verdict => {
    const required = 'requiredFilter' in subject ? subject.requiredFilter : detailRequirement(subject.tags, filters);
    if (required === 'unrated') return 'unrated';
    if (required) {
      if (!token || session?.kind === 'unauthorized') return 'login';
      if (error || (session && !user)) return 'error';
      if (!user) return 'checking';
      if (contentFilter !== 'developer' && contentFilter !== required) return 'filtered';
    }
    if ('tags' in subject && isWithheldBy(subject.tags, settings, filters)) return 'filtered';
    return 'allowed';
  };
}

/** Re-evaluate even an already open viewer when its account, public rules or device settings change. */
export function useDetailViewer(token: string | null) {
  const { data, error, refresh } = useResource(sessionUser, token ? { token } : SKIP);
  const fingerprint = useBrowsingFingerprint();
  const granted = useCurrentGrant(token, grantDeadline(data));
  const developer = useStoredBoolean(LS_KEYS.developer) && granted;
  const check = useMemo(
    () => detailViewer(token, data, error, developer, fingerprint),
    [token, data, error, developer, fingerprint],
  );
  return { check, refresh, fingerprint };
}

/** A stored history or chat URL is neither a rating nor proof that the URL belongs to this ID. */
export function useVerifiedPreviews(ids: readonly number[]): ReadonlyMap<number, PonyImage> {
  const { token } = useSession();
  const { check, fingerprint } = useDetailViewer(token);
  const { data } = useResource(folderCovers, token && ids.length ? { ids, fp: fingerprint } : SKIP);
  return useMemo(() => {
    const previews = new Map<number, PonyImage>();
    for (const image of Object.values(data ?? {})) {
      if (check(image) === 'allowed') previews.set(image.id, image);
    }
    return previews;
  }, [data, check]);
}

/** Media warmed outside React (e.g. a history click) must pass the same check at dispatch time. */
export function canWarmDetail(image: ImagePreview): boolean {
  const token = readToken();
  const session = token ? sessionUser.peek({ token }) : undefined;
  const developer = developerModeEnabled() && Date.now() < grantDeadline(session?.data);
  return detailViewer(token, session?.data, session?.error, developer)(image) === 'allowed';
}

/** Older readers display the stored URL without checking the current viewer. */
export function historyPreviewUrl(image: PonyImage): string {
  return detailRequirement(image.tags, currentBlockFilters()) ? '' : microImageSource(image);
}

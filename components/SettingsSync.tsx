'use client';

import { useEffect } from 'react';
import { reconcileSeasonalThemes, syncSeasonalCookies } from '@/lib/appearance';
import { settingsSyncBridge } from '@/lib/resources';
import { hasSeasonalSnapshot, installSeasonalThemes, parseSeasonalThemesResponse } from '@/lib/seasonalThemes';
import { bindSettingsSync } from '@/lib/settingsSync';

/**
 * Starts the settings sync (`lib/settingsSync.ts`) on every route once the app has mounted: from
 * then on it follows the session, adopts the account's settings from each account read and writes
 * this device's changes back. Also mirrors seasonal cookies updated by `prePaint` and falls back
 * to `GET /api/v1/seasonal-themes` only when the SSR bootstrap failed to inline a snapshot.
 */
export default function SettingsSync() {
  useEffect(() => {
    syncSeasonalCookies();
    const unbind = bindSettingsSync(settingsSyncBridge);
    if (typeof window !== 'undefined' && window.__picponyRoutePolicy && !hasSeasonalSnapshot()) {
      const controller = new AbortController();
      void fetch('/api/v1/seasonal-themes', { cache: 'no-store', signal: controller.signal })
        .then((response) => (response.ok ? response.json() : null))
        .then((body) => {
          const themes = parseSeasonalThemesResponse(body);
          if (!themes) return;
          installSeasonalThemes(themes);
          reconcileSeasonalThemes();
        })
        .catch(() => {
          /* Offline or backend unavailable: deterministic Beijing holiday fallback stays active. */
        });
      return () => {
        controller.abort();
        unbind();
      };
    }
    return unbind;
  }, []);
  return null;
}

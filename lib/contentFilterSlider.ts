/**
 * Pure model for the sidebar home-gallery content-filter slider.
 * Mirrors the eligibility gate in `app/settings/PreferencesPane.tsx` and `lib/settingsSync.ts`:
 * the switcher appears only for signed-in accounts that meet `SPOILERS_MIN_AGE` (`blocked === null`),
 * and `developer` is offered only when developer mode is enabled or already selected.
 */

export type ContentFilterLevel = 'safe' | 'spoilers' | 'developer';
export type SpoilersBlockReason = 'signed-out' | 'no-birthday' | 'too-young';

export interface ContentFilterStop {
  value: ContentFilterLevel;
  label: string;
  disabled: boolean;
}

export interface ContentFilterSliderModel {
  stops: readonly ContentFilterStop[];
  valueIndex: number;
  currentStop: ContentFilterStop;
  /** True only when the signed-in account passes the age gate (`spoilersBlockedBy(user) === null`). */
  available: boolean;
}

const LEVEL_LABEL: Record<ContentFilterLevel, string> = {
  safe: '完全安全',
  spoilers: '中等限制',
  developer: '开发者模式',
};

function normalizeContentFilter(raw: string): ContentFilterLevel {
  if (raw === 'spoilers' || raw === 'developer') return raw;
  return 'safe';
}

/**
 * Builds the discrete slider stops, clamped current index and availability verdict
 * for the current `contentFilter`, `spoilersBlockedBy(user)` verdict and developer flag.
 */
export function buildContentFilterSliderModel(
  rawFilter: string,
  blocked: SpoilersBlockReason | null,
  developer: boolean,
): ContentFilterSliderModel {
  const normalized = normalizeContentFilter(rawFilter);
  const available = blocked === null;
  const hasDeveloper = available && (developer || normalized === 'developer');

  const stops: ContentFilterStop[] = [
    { value: 'safe', label: LEVEL_LABEL.safe, disabled: false },
    { value: 'spoilers', label: LEVEL_LABEL.spoilers, disabled: !available },
    ...(hasDeveloper ? [{ value: 'developer' as const, label: LEVEL_LABEL.developer, disabled: false }] : []),
  ];

  // Never surface an illegal `spoilers` or `developer` pose while gated.
  const effective: ContentFilterLevel = !available ? 'safe' : normalized;
  const foundIndex = stops.findIndex((stop) => stop.value === effective);
  const valueIndex = foundIndex >= 0 ? foundIndex : 0;

  return {
    stops,
    valueIndex,
    currentStop: stops[valueIndex] ?? stops[0]!,
    available,
  };
}

/** Returns the target filter for a discrete stop index, or `null` when unavailable, out of bounds or disabled. */
export function resolveFilterSelection(model: ContentFilterSliderModel, nextIndex: number): ContentFilterLevel | null {
  if (!model.available || !Number.isInteger(nextIndex)) return null;
  const stop = model.stops[nextIndex];
  if (!stop || stop.disabled) return null;
  return stop.value;
}

/** The sidebar filter appears only on the home gallery tab while the sidebar is expanded. */
export function isSidebarFilterVisible({
  onHome,
  forumTab,
  expanded,
  compact,
}: {
  onHome: boolean;
  forumTab: boolean;
  expanded: boolean;
  compact: boolean;
}): boolean {
  return onHome && !forumTab && expanded && !compact;
}

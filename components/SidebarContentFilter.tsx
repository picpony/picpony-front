'use client';

import { useId } from 'react';
import Collapse from '@/components/Collapse';
import Slider from '@/components/Slider';
import { heroOwnsScreen } from '@/lib/appScroller';
import { LS_KEYS } from '@/lib/constants';
import { buildContentFilterSliderModel, resolveFilterSelection } from '@/lib/contentFilterSlider';
import { useSession, useStoredBoolean } from '@/lib/hooks';
import { scrollAppToTop } from '@/lib/scrollTo';
import { changeSyncedSetting, spoilersBlockedBy, useSyncedSetting } from '@/lib/settingsSync';
import { cn } from '@/lib/utils';

interface SidebarContentFilterProps {
  /** Shown only on the home gallery tab while the sidebar is expanded (desktop expanded or phone drawer). */
  visible: boolean;
}

/**
 * Quiet tonal content-filter sub-shelf docked beneath 首页 inside the sidebar's browse run.
 * Omitted completely when signed out or under the age gate (`spoilersBlockedBy(user) !== null`).
 * Shares the single `contentFilter` synced setting with `/settings` (`app/settings/PreferencesPane.tsx`),
 * refreshing the home gallery immediately via the browsing fingerprint with zero extra network reads.
 */
export default function SidebarContentFilter({ visible }: SidebarContentFilterProps) {
  const sliderId = useId();
  /* Full session record (carries `birthday` for `spoilersBlockedBy`), unlike `SidebarUser`. */
  const { user } = useSession();
  const developer = useStoredBoolean(LS_KEYS.developer);
  const filter = useSyncedSetting('contentFilter');

  const blocked = spoilersBlockedBy(user);
  const model = buildContentFilterSliderModel(filter, blocked, developer);
  if (!model.available) return null;

  const handleValueChange = (nextIndex: number) => {
    const next = resolveFilterSelection(model, nextIndex);
    if (next && next !== model.currentStop.value) {
      // A different filter drops the old grid. Keep the new loader in view while the footer holds its height.
      if (visible && window.location.pathname === '/' && !heroOwnsScreen()) scrollAppToTop({ smooth: false });
      changeSyncedSetting('contentFilter', next);
    }
  };

  const threeStops = model.stops.length === 3;

  return (
    <Collapse open={visible} className="sidebar-filter-collapse">
      {/* `bg-surface-container-high` steps gently above the `surface-container-low` drawer without
          competing with `首页`'s `secondary-container` active pill or the main `surface` canvas.
          `rounded-xs` matches the `.sidebar-run` interior 4dp seams on both edges — docking to
          `首页` above and `论坛` below across uniform 2dp gaps. `md:w-66` locks the expanded 264dp
          column so narrowing into the 80dp icon rail clips cleanly without wrapping.
          `data-no-drawer-swipe` keeps horizontal drags on the phone modal drawer from closing it. */}
      <div
        data-sidebar-filter=""
        data-no-drawer-swipe=""
        className="w-full overflow-x-clip rounded-xs bg-surface-container-high py-3 forced-boundary md:w-66"
      >
        <div className="px-4">
          <label htmlFor={sliderId} className="block select-none truncate text-label-m text-on-surface-variant">
            内容分级
          </label>
        </div>

        {/* Full-width compact slider whose `inset-x-4.5` rail aligns the 4dp handle's outer edges
            at 0% and 100% flush to `px-4` (16dp) — matching the label, stop scale and nav icons.
            `pointer-coarse:-my-1` keeps the full 48dp coarse touch target while tightening visual
            proximity between the 28dp handle and its non-interactive labels on touch devices. */}
        <Slider
          id={sliderId}
          size="compact"
          className="pointer-coarse:-my-1"
          min={0}
          max={model.stops.length - 1}
          step={1}
          value={model.valueIndex}
          disabled={!model.available}
          ticks
          aria-label="内容分级"
          valueText={(index) => model.stops[index]?.label ?? model.currentStop.label}
          onValueChange={handleValueChange}
        />

        {/* Non-interactive scale annotations; all pointer and keyboard interaction belongs to the Slider. */}
        <div
          className={cn(
            'select-none px-4',
            threeStops ? 'grid grid-cols-[1fr_auto_1fr] items-center gap-2' : 'flex items-center justify-between gap-2',
          )}
        >
          {model.stops.map((stop, index) => {
            const active = index === model.valueIndex;
            const isFirst = index === 0;
            const isLast = index === model.stops.length - 1;
            return (
              <span
                key={stop.value}
                data-sidebar-filter-stop={stop.value}
                data-active={active ? 'true' : undefined}
                data-label={stop.label}
                className={cn(
                  'sidebar-filter-stop-label grid max-w-full min-w-0 items-center transition-colors spring-fast-effects',
                  isFirst ? 'justify-items-start' : isLast ? 'justify-items-end' : 'justify-items-center',
                  threeStops && isFirst && 'justify-self-start',
                  threeStops && !isFirst && !isLast && 'justify-self-center',
                  threeStops && isLast && 'justify-self-end',
                  active ? 'text-label-m-emphasized text-on-surface' : 'text-label-m text-on-surface-variant',
                )}
              >
                <span className="col-start-1 row-start-1 max-w-full truncate">{stop.label}</span>
              </span>
            );
          })}
        </div>
      </div>
    </Collapse>
  );
}

'use client';

import { useId } from 'react';
import { MdFilterList } from '@/components/icons/shell';
import Collapse from '@/components/Collapse';
import Slider from '@/components/Slider';
import { LS_KEYS } from '@/lib/constants';
import { buildContentFilterSliderModel, resolveFilterSelection } from '@/lib/contentFilterSlider';
import { useSession, useStoredBoolean } from '@/lib/hooks';
import { ICON } from '@/lib/icons';
import { changeSyncedSetting, spoilersBlockedBy, useSyncedSetting } from '@/lib/settingsSync';
import { cn } from '@/lib/utils';

interface SidebarContentFilterProps {
  /** Shown only on the home gallery tab while the sidebar is expanded (desktop expanded or phone drawer). */
  visible: boolean;
}

/**
 * Quick content-filter switcher docked directly beneath 首页 inside the sidebar's browse run.
 * Hidden completely when signed out or under the age gate (`spoilersBlockedBy(user) !== null`).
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
      changeSyncedSetting('contentFilter', next);
    }
  };

  const threeStops = model.stops.length === 3;

  return (
    <Collapse open={visible} className="sidebar-filter-collapse">
      {/* `rounded-t-xs rounded-b-lg` pairs the card with the active `首页` pill above (`rounded-t-lg
          rounded-b-xs`) across a 2dp seam, forming one M3 Expressive grouped module. `md:w-66` locks
          the card to the expanded 264dp column so narrowing into the 80dp icon rail clips cleanly
          without wrapping. `data-no-drawer-swipe` keeps horizontal touch drags on the phone modal
          drawer from triggering swipe-to-close. */}
      <div
        data-sidebar-filter=""
        data-no-drawer-swipe=""
        className="w-full overflow-x-clip rounded-t-xs rounded-b-lg bg-surface-container-lowest py-2.5 forced-boundary md:w-66"
      >
        <div className="flex items-center gap-1.5 px-4">
          <MdFilterList size={ICON.dense} aria-hidden="true" className="text-on-surface-variant shrink-0" />
          <label htmlFor={sliderId} className="text-label-m text-on-surface-variant truncate">
            内容分级
          </label>
        </div>

        {/* `-mx-1.5` compensates for `SliderRail`'s 22dp half-thumb inset (`22 - 6 = 16dp`) so the
            visible track aligns optically flush with `px-4` (matching `首页`'s leading icon) while
            keeping 12dp clip clearance around the handle's focus ring. */}
        <div className="-mx-1.5 mt-0.5">
          <Slider
            id={sliderId}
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
        </div>

        <div
          className={cn(
            'mt-0.5 px-3',
            threeStops ? 'grid grid-cols-[1fr_auto_1fr] items-center gap-1' : 'flex items-center justify-between gap-2',
          )}
        >
          {model.stops.map((stop, index) => {
            const active = index === model.valueIndex;
            return (
              <button
                key={stop.value}
                type="button"
                tabIndex={-1}
                disabled={stop.disabled}
                aria-pressed={active}
                data-sidebar-filter-stop={stop.value}
                data-ripple
                onClick={() => handleValueChange(index)}
                className={cn(
                  'relative max-w-full cursor-pointer truncate rounded-full px-2 py-0.5 transition-ui state-layer ripple-secondary focus-visible:outline-hidden focus-visible:ring-2 focus-ring',
                  threeStops && index === 0 && 'justify-self-start',
                  threeStops && index === 1 && 'justify-self-center',
                  threeStops && index === 2 && 'justify-self-end',
                  active
                    ? 'bg-secondary-container text-on-secondary-container text-label-m-emphasized forced-selected'
                    : 'text-on-surface-variant text-label-m',
                )}
              >
                {stop.label}
              </button>
            );
          })}
        </div>
      </div>
    </Collapse>
  );
}

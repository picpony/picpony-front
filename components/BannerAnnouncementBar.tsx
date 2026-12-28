'use client';

import { useEffect, useState } from 'react';
import { MdCampaign, MdClose } from '@/components/icons/shell';
import IconButton from '@/components/IconButton';
import Collapse from '@/components/Collapse';
import { bannerAnnouncements } from '@/lib/resources';
import { useResource } from '@/lib/resource';
import { LS_KEYS } from '@/lib/constants';
import { ICON } from '@/lib/icons';
import { motionTier } from '@/lib/appearance';
import type { BannerAnnouncement, BannerTone } from '@/lib/types/message';

const TONES: Record<BannerTone, string> = {
  info: 'bg-secondary-container text-on-secondary-container',
  success: 'bg-success-container text-on-success-container',
  warning: 'bg-warning-container text-on-warning-container',
  error: 'bg-error-container text-on-error-container',
};

/** A banner is dismissed per revision, so an edited notice shows again. */
const keyOf = (banner: BannerAnnouncement) => `${banner.id}:${banner.revision}`;

function readDismissed(): string[] {
  try {
    const raw = localStorage.getItem(LS_KEYS.bannerAnnouncementsDismissed);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string') : [];
  } catch {
    return [];
  }
}

function writeDismissed(entries: string[]) {
  try {
    localStorage.setItem(LS_KEYS.bannerAnnouncementsDismissed, JSON.stringify(entries.slice(-100)));
  } catch {
    /* Blocked storage: the dismissal still holds for this view. */
  }
}

/**
 * The site-wide banner announcements, below the app bar.
 *
 * Each row is a `Collapse` (docs/motion.md#surfaces-and-layout): it arrives from the closed
 * pose with its data and closes on its own height when dismissed. A dismissed row stays mounted
 * until that run ends, then is dropped; with `list` motion off there is no run to wait for.
 */
export default function BannerAnnouncementBar({ inert }: { inert?: boolean }) {
  const read = useResource(bannerAnnouncements, {});
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set());
  /* Rows wait for the stored dismissals, so a dismissed one never mounts only to close. */
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const stored = readDismissed();
    queueMicrotask(() => {
      setDismissed(new Set(stored));
      setReady(true);
    });
  }, []);

  const rows = ready ? (read.data ?? []).filter((banner) => !gone.has(keyOf(banner))) : [];
  if (rows.length === 0) return null;

  const dismiss = (banner: BannerAnnouncement) => {
    const key = keyOf(banner);
    const next = [...readDismissed().filter((entry) => entry !== key), key];
    writeDismissed(next);
    setDismissed(new Set(next));
    if (motionTier('list') === 'off') setGone((previous) => new Set(previous).add(key));
  };

  return (
    <div role="region" aria-label="横幅公告" inert={inert || undefined} className="flex shrink-0 flex-col">
      {rows.map((banner) => {
        const key = keyOf(banner);
        const open = !dismissed.has(key);
        return (
          <Collapse
            key={key}
            open={open}
            inert={inert}
            data-collapse-enter
            onTransitionEnd={(event) => {
              /* The row's own two tracks, not a control's transition bubbling up. */
              if (!open && event.target === event.currentTarget && event.propertyName === 'grid-template-rows') {
                setGone((previous) => new Set(previous).add(key));
              }
            }}
          >
            <div
              className={`flex min-h-12 items-center gap-3 py-2 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] ${TONES[banner.tone] ?? TONES.info}`}
            >
              <MdCampaign size={ICON.dense} className="shrink-0" aria-hidden="true" />
              <p className="min-w-0 flex-1 text-body-m wrap-anywhere">
                <strong className="text-body-m-emphasized">{banner.title}</strong>
                {banner.content && <span> · {banner.content}</span>}
                {banner.link_url && (
                  <>
                    {' '}
                    <a
                      href={banner.link_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="rounded-xs underline underline-offset-2 focus-visible:outline-hidden focus-visible:ring-2 focus-ring"
                    >
                      {banner.link_text || '查看详情'}
                    </a>
                  </>
                )}
              </p>
              <IconButton
                variant="on-container"
                size="sm"
                dismiss
                onClick={() => dismiss(banner)}
                aria-label={`关闭公告「${banner.title}」`}
                className="-mr-1"
                icon={<MdClose />}
              />
            </div>
          </Collapse>
        );
      })}
    </div>
  );
}

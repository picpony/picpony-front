'use client';

import { useEffect, useState } from 'react';
import { MdCampaign } from 'react-icons/md';
import { MdClose } from '@/components/icons/shell';
import IconButton from '@/components/IconButton';
import { bannerAnnouncements } from '@/lib/resources';
import { useResource } from '@/lib/resource';
import { LS_KEYS } from '@/lib/constants';
import { ICON } from '@/lib/icons';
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

/** The site-wide banner announcements, below the app bar. */
export default function BannerAnnouncementBar({ inert }: { inert?: boolean }) {
  const read = useResource(bannerAnnouncements, {});
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    const stored = readDismissed();
    queueMicrotask(() => setDismissed(new Set(stored)));
  }, []);

  const visible = (read.data ?? []).filter((banner) => !dismissed.has(keyOf(banner)));
  if (visible.length === 0) return null;

  const dismiss = (banner: BannerAnnouncement) => {
    const next = [...readDismissed().filter((entry) => entry !== keyOf(banner)), keyOf(banner)];
    writeDismissed(next);
    setDismissed(new Set(next));
  };

  return (
    <div role="region" aria-label="横幅公告" inert={inert || undefined} className="flex shrink-0 flex-col">
      {visible.map((banner) => (
        <div
          key={banner.id}
          className={`flex items-center gap-2 py-1.5 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] ${TONES[banner.tone] ?? TONES.info}`}
        >
          <MdCampaign size={ICON.dense} className="shrink-0" aria-hidden="true" />
          <p className="text-body-s-emphasized min-w-0 flex-1">
            <span>{banner.title}</span>
            {banner.content && <span className="font-normal"> · {banner.content}</span>}
            {banner.link_url && (
              <>
                {' '}
                <a
                  href={banner.link_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-normal underline underline-offset-2"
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
            className="-mr-1.5"
            icon={<MdClose />}
          />
        </div>
      ))}
    </div>
  );
}

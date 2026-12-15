'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { MdOpenInNew } from 'react-icons/md';
import ButtonLink from '@/components/ButtonLink';
import Card from '@/components/Card';
import IconButton from '@/components/IconButton';
import { CopyGlyph } from '@/components/icons/actionGlyphs';
import { showToast } from '@/components/Toast';
import { copyText } from '@/lib/utils';
import { ABOUT_QR_ITEMS, type AboutQrTone } from './aboutQrData';
import AboutQrArtwork from './AboutQrArtwork';

/**
 * The `/about` horizontal QR diptych — 官方 QQ 群 & 在爱发电赞助我们.
 *
 * Lives inside `AboutFrame` above the team roster so `loading.tsx` and `AboutContent` paint the
 * exact same compact geometry from frame zero with zero layout shift when the roster lands.
 */
export default function AboutQrSection() {
  const headingId = useId();
  const [receipt, setReceipt] = useState<{ id: AboutQrTone; request: number } | null>(null);
  const timerRef = useRef<number | null>(null);
  const latest = useRef(0);

  useEffect(() => {
    return () => {
      latest.current = 0;
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = useCallback(async (id: AboutQrTone, url: string) => {
    // Both cards share the acknowledgement. Ignore a late resolution from an earlier press.
    const request = ++latest.current;
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    setReceipt(null);
    const ok = await copyText(url);
    if (request !== latest.current) return;
    showToast(ok ? '已复制链接' : '复制失败，请手动复制', ok ? 'success' : 'error');
    if (!ok) return;
    setReceipt({ id, request });
    timerRef.current = window.setTimeout(() => {
      setReceipt(null);
      timerRef.current = null;
    }, 1800);
  }, []);

  return (
    <section aria-labelledby={headingId} className="@container/about-qr m3-row">
      <h2 id={headingId} className="sr-only">
        社区与赞助
      </h2>

      <div className="grid grid-cols-1 gap-0.5 @[44rem]/about-qr:grid-cols-2">
        {ABOUT_QR_ITEMS.map((item) => {
          const isCommunity = item.id === 'community';
          const copied = receipt?.id === item.id;
          return (
            <Card
              key={item.id}
              variant="elevated"
              padding="none"
              radius="row"
              data-qr-tone={item.id}
              className="about-qr-scope @container/qr-card p-4"
            >
              <div className="flex flex-col gap-3 @[19rem]/qr-card:flex-row @[19rem]/qr-card:items-center @[24rem]/qr-card:gap-4">
                {/* Borderless tonal paper well: separates cleanly from `surface-container` by tone
                    alone (`forced-boundary` restores a 1px edge under Windows High Contrast). */}
                <div className="flex shrink-0 justify-center">
                  <div className="about-qr-paper forced-boundary aspect-square w-36 overflow-hidden rounded-md @[19rem]/qr-card:w-32 @[24rem]/qr-card:w-36">
                    <AboutQrArtwork item={item} />
                  </div>
                </div>

                {/* Caption + sibling action row aligned to the QR paper's vertical span. */}
                <div className="flex min-w-0 flex-1 flex-col justify-between self-stretch py-0.5">
                  <div className="text-center @[19rem]/qr-card:text-left">
                    <h3 className="text-title-m-emphasized text-on-surface">{item.title}</h3>
                    <p className="mt-1.5 text-body-s text-on-surface-variant">{item.subtitle}</p>
                  </div>

                  <div className="mt-auto flex items-center gap-2 pt-3">
                    <ButtonLink
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      prefetch={false}
                      variant={isCommunity ? 'accent' : 'tertiary'}
                      size="md"
                      trailingIcon={<MdOpenInNew />}
                      className="min-w-0 flex-1"
                    >
                      {item.actionLabel}
                    </ButtonLink>
                    <IconButton
                      variant="tonal"
                      size="md"
                      icon={<CopyGlyph receipt={copied ? receipt.request : undefined} />}
                      aria-label={item.copyAriaLabel}
                      tooltip={copied ? '已复制链接' : '复制链接'}
                      onClick={() => void handleCopy(item.id, item.url)}
                    />
                  </div>
                </div>
              </div>
            </Card>
          );
        })}
      </div>
    </section>
  );
}

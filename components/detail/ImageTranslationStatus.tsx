'use client';

import { MdErrorOutline, MdTranslate } from 'react-icons/md';
import Button from '@/components/Button';
import Spinner from '@/components/Spinner';
import { ICON } from '@/lib/icons';
import type { ImageTranslation } from '@/lib/translation';

/** What the job is doing, in the original front end's words. */
function progressText({ phase }: Pick<ImageTranslation, 'phase'>): string {
  switch (phase) {
    case 'requesting':
      return '正在提交翻译…';
    case 'translating':
      return '正在翻译…';
    case 'loading':
      return '翻译完成，正在加载译图…';
    default:
      return '';
  }
}

/**
 * Keep the original accessible while Lens processes the image.
 * A live region, so a screen reader hears the job move without the reader chasing it.
 */
export default function ImageTranslationStatus({ translation }: { translation: ImageTranslation }) {
  const { phase, shown, message, toggle } = translation;
  const busy = phase === 'requesting' || phase === 'translating' || phase === 'loading';
  const visible = busy || phase === 'failed' || phase === 'stalled' || shown;

  return (
    <div role="status" className="empty:hidden">
      {visible && (
        <div className="flex min-h-10 min-w-0 items-center gap-2 pt-5 text-body-m text-on-surface-variant">
          {busy ? (
            <Spinner size="sm" />
          ) : phase === 'failed' ? (
            <MdErrorOutline size={ICON.control} className="shrink-0 text-error" aria-hidden="true" />
          ) : (
            <MdTranslate size={ICON.control} className="shrink-0 text-primary-ink" aria-hidden="true" />
          )}
          <p className="min-w-0 flex-1 tabular-nums">
            {busy
              ? progressText(translation)
              : phase === 'failed'
                ? (message ?? '翻译失败，请稍后再试')
                : phase === 'stalled'
                  ? '翻译耗时较长，仍在后台处理，请稍后再试'
                  : '正在显示译图'}
          </p>
          {(phase === 'failed' || phase === 'stalled') && (
            <Button variant="text" size="xs" className="shrink-0" onClick={toggle}>
              重试
            </Button>
          )}
          {shown && (
            <Button variant="text" size="xs" className="shrink-0" onClick={toggle}>
              显示原图
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

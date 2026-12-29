'use client';

import { useState } from 'react';
import { MdMenuBook } from 'react-icons/md';
import Button from '@/components/Button';
import ErrorRetry from '@/components/ErrorRetry';
import { useConfirm } from '@/components/ConfirmDialog';
import { apiErrorMessage } from '@/lib/api/errors';
import type { WikiEntry } from '@/lib/api/admin';
import { useResource, SKIP } from '@/lib/resource';
import { wikiMatch } from './resources';
import { applyWiki, wikiSuggestions, type WikiPart, type TagForm } from './model';

export default function WikiReference({
  token,
  en,
  expanded,
  busy,
  form,
  onUse,
}: {
  token: string;
  en: string;
  expanded: boolean;
  busy: boolean;
  form: TagForm;
  onUse: (entry: WikiEntry, part: WikiPart) => void;
}) {
  const [open, setOpen] = useState(expanded);
  const { confirmThen, confirmDialog } = useConfirm();
  const { data, error, refresh, isLoading } = useResource(wikiMatch, open ? { token, en } : SKIP);
  const suggestions = data ? wikiSuggestions(data) : null;
  const parts = [
    ['names', '译名与别名'],
    ['source', '出处'],
    ['description', '简介'],
  ] as const;
  const available = parts.filter(([part]) => suggestions?.[part]);
  function applyPart(entry: WikiEntry, part: WikiPart) {
    if (busy) return;
    const next = applyWiki(form, entry, part);
    const replacing =
      (next.translations !== form.translations && form.translations.trim()) ||
      (next.description !== form.description && form.description.trim());
    if (replacing)
      confirmThen(
        '确认替换草稿内容',
        '将用百科内容替换所选字段。空缺项保留原值，保存后才会写入词库。',
        () => onUse(entry, part),
        { tone: 'filled', confirmLabel: '替换草稿' },
      );
    else onUse(entry, part);
  }
  return (
    <>
      <section className="min-w-0 space-y-2" aria-label="百科参考">
        <div className="flex flex-wrap items-center gap-2">
          <Button size="xs" variant="tonal" icon={<MdMenuBook />} aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? '收起百科' : '对照百科'}
          </Button>
          {open && data && !error && (
            <span className="text-body-s text-on-surface-variant wrap-anywhere">
              {data.en}
              {data.alternate ? ' · ' + data.alternate : ''}
            </span>
          )}
        </div>
        {open &&
          (error ? (
            <ErrorRetry size="inline" title="百科读取失败" message={apiErrorMessage(error)} onRetry={refresh} />
          ) : isLoading || data === undefined ? (
            <p role="status" className="text-body-s text-on-surface-variant">
              正在读取百科…
            </p>
          ) : !data || !suggestions || !available.length ? (
            <p className="text-body-s text-on-surface-variant">
              {data ? '同名百科暂无可用内容' : '未找到同名百科词条'}
            </p>
          ) : (
            <div className="divide-y divide-outline-variant rounded-xl bg-surface-container-low px-3">
              {available.map(([part, label]) => (
                <div key={part} className="space-y-1 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-label-l text-on-surface-variant">{label}</h4>
                    <Button size="xs" variant="text" disabled={busy} onClick={() => applyPart(data, part)}>
                      使用{label}
                    </Button>
                  </div>
                  <p className="text-body-m whitespace-pre-wrap wrap-anywhere">{suggestions[part]}</p>
                </div>
              ))}
              <div className="flex flex-wrap items-center justify-between gap-2 py-2">
                <p className="text-body-s text-on-surface-variant">只填入草稿，空缺项不覆盖</p>
                {available.length > 1 && (
                  <Button size="xs" variant="tonal" disabled={busy} onClick={() => applyPart(data, 'all')}>
                    全部填入草稿
                  </Button>
                )}
              </div>
            </div>
          ))}
      </section>
      {confirmDialog}
    </>
  );
}

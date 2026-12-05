'use client';

import { useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import CheckGlyph from '@/components/CheckGlyph';
import { Input } from '@/components/Input';
import Popover, { estimateMenuHeight, suggestionRow } from '@/components/Popover';
import { useCombobox } from '@/lib/useCombobox';
import { cn } from '@/lib/utils';

const ROW = suggestionRow({ variant: 'menu' });
const MAX_VISIBLE_SUGGESTIONS = 200;

/**
 * Editable model-ID field backed by the selected parent provider's discovered `model_catalog`.
 * Uses the shared `useCombobox` + `Popover` contract: clicking or typing filters the parent's
 * catalogue without pre-selecting row 0, so manual model IDs and Enter submission both work.
 */
export default function ModelCatalogField({
  value,
  onChange,
  onPick,
  catalog,
  providerName,
  error,
  readOnly,
}: {
  value: string;
  onChange: (value: string) => void;
  onPick?: (model: string) => void;
  catalog: readonly string[];
  providerName: string;
  error?: ReactNode;
  readOnly?: boolean;
}) {
  const anchorRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  const options = useMemo(() => {
    const query = value.trim().toLowerCase();
    const matched = query ? catalog.filter((item) => item.toLowerCase().includes(query)) : catalog;
    return matched.slice(0, MAX_VISIBLE_SUGGESTIONS);
  }, [catalog, value]);

  const box = useCombobox({
    options,
    open: open && !readOnly,
    onOpenChange: (next) => setOpen(next && !readOnly),
    onSelect: (model) => {
      if (onPick) onPick(model);
      else onChange(model);
    },
    onCompositionEnd: () => {
      if (!readOnly && catalog.length > 0) setOpen(true);
    },
    resetKey: `${providerName}\n${value}`,
  });

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const next = event.target.value;
    onChange(next);
    if (!readOnly && catalog.length > 0 && !box.isComposing()) setOpen(true);
  };

  const trimmed = value.trim();
  const helper =
    catalog.length > 0
      ? `已从供应商「${providerName}」加载 ${catalog.length} 个候选模型，可点选或直接输入`
      : providerName
        ? `供应商「${providerName}」尚未拉取模型目录，可直接输入模型名称`
        : '请先选择所属供应商';

  return (
    <div ref={anchorRef}>
      <Input
        label="模型名称"
        value={value}
        readOnly={readOnly}
        error={error}
        helper={helper}
        maxLength={160}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        {...box.inputProps}
        onFocus={() => {
          if (!readOnly && catalog.length > 0) setOpen(true);
        }}
        onClick={() => {
          if (!readOnly && catalog.length > 0) setOpen(true);
        }}
        onChange={handleChange}
        onBlur={() => setOpen(false)}
      />
      <Popover
        open={box.isOpen}
        onClose={() => setOpen(false)}
        anchorRef={anchorRef}
        maxHeight={288}
        estimatedHeight={estimateMenuHeight(options.length, ROW.height)}
        {...box.listboxProps}
        aria-label="供应商可用模型列表"
      >
        {options.map((model, index) => {
          const isCurrent = trimmed === model;
          return (
            <div key={model} {...box.getOptionProps(index)} className={cn(ROW.className, box.optionClassName(index))}>
              <span className="min-w-0 flex-1 truncate font-mono text-label-l text-on-surface">{model}</span>
              <span className="grid size-5 shrink-0 place-items-center" aria-hidden="true">
                <CheckGlyph
                  weight="light"
                  className={cn('size-4 text-primary-ink', isCurrent ? 'opacity-100' : 'opacity-0')}
                />
              </span>
            </div>
          );
        })}
      </Popover>
    </div>
  );
}

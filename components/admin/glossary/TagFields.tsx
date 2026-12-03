'use client';

import { MdArrowDownward } from 'react-icons/md';
import Button from '@/components/Button';
import Card from '@/components/Card';
import { Input } from '@/components/Input';
import MarkdownEditor from '@/components/MarkdownEditor';
import Select from '@/components/Select';
import ToggleSwitch from '@/components/ToggleSwitch';
import { FormGrid } from '../AdminForm';
import { TAG_CATEGORIES, type DerpiTagRow, type TagForm } from './model';
import type { Feedback } from './resources';
import TagSuggestField from './TagSuggestField';

export type TagFormErrors = Partial<Record<'en', string>>;

/**
 * A dictionary entry's fields — the inline editor under a row and the create dialog are this one
 * column of labelled fields (R9-010: the editor was a two-column table under 「字段 / 内容」).
 * A new entry's English tag is a combobox of Derpibooru's tags; an existing one's is fixed.
 */
export default function TagFields({
  prefix,
  form,
  errors,
  busy,
  creating,
  onChange,
}: {
  prefix: string;
  form: TagForm;
  errors: TagFormErrors;
  busy: boolean;
  creating: boolean;
  onChange: (next: Partial<TagForm>) => void;
}) {
  return (
    <>
      <FormGrid>
        {creating ? (
          <TagSuggestField
            id={`${prefix}-en`}
            value={form.en}
            error={errors.en}
            readOnly={busy}
            onChange={(en) => onChange({ en })}
            onPick={(tag: DerpiTagRow) =>
              onChange({ en: tag.name, category: tag.category || 'general', search_count: tag.images || 0 })
            }
          />
        ) : (
          <Input
            id={`${prefix}-en`}
            label="英文标签"
            value={form.en}
            readOnly
            className="font-mono"
            helper="英文标签不可修改"
          />
        )}
        <Select
          label="分类"
          value={form.category}
          options={TAG_CATEGORIES}
          disabled={busy}
          onChange={(category) => onChange({ category })}
        />
      </FormGrid>
      <Input
        id={`${prefix}-cn`}
        label="中文翻译"
        value={form.translations}
        readOnly={busy}
        placeholder="例如：紫悦，暮光闪闪，ts"
        helper="第一个是主译名，其余为别名，用逗号分隔"
        onChange={(event) => onChange({ translations: event.target.value })}
      />
      {/* Markdown, rendered by `MarkdownRenderer` wherever the entry is read. */}
      <div>
        <p className="mb-2 text-body-m text-on-surface">标签简介</p>
        <MarkdownEditor
          size="compact"
          label="标签简介"
          describedBy={`${prefix}-description-helper`}
          value={form.description}
          disabled={busy}
          placeholder="例如：该角色首次登场于第一季…"
          onChange={(description) => onChange({ description })}
        />
        <p id={`${prefix}-description-helper`} className="mt-1 text-body-s text-on-surface-variant">
          支持 Markdown 格式
        </p>
      </div>
      {/* 限制级 (review P6-O6) — the one mark the backend's dictionary row keeps (`restricted`). */}
      {form.flags && (
        <ToggleSwitch
          layout="row"
          label="限制级标签"
          checked={form.flags.restricted}
          disabled={busy}
          onChange={(restricted) => onChange({ flags: { restricted } })}
        />
      )}
    </>
  );
}

/** The feedback a save will close, shown above the fields while it is being handled. */
export function WorkOrderNote({ workOrder, onUse }: { workOrder: Feedback; onUse: () => void }) {
  return (
    <Card variant="filled" padding="sm" className="flex flex-wrap items-start gap-3">
      <div className="min-w-0 flex-1">
        <p className="text-label-l tabular-nums text-on-surface">
          {`正在处理反馈 #${workOrder.id} · ${workOrder.username || '访客'}`}
        </p>
        <p className="mt-0.5 whitespace-pre-wrap wrap-anywhere text-body-m text-on-surface-variant">
          {workOrder.content}
        </p>
      </div>
      <Button type="button" variant="tonal" size="xs" icon={<MdArrowDownward />} onClick={onUse}>
        填入中文翻译
      </Button>
    </Card>
  );
}

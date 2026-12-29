'use client';

import { MdArrowDownward } from 'react-icons/md';
import Button from '@/components/Button';
import Card from '@/components/Card';
import { Input } from '@/components/Input';
import MarkdownEditor from '@/components/MarkdownEditor';
import Select from '@/components/Select';
import ToggleSwitch from '@/components/ToggleSwitch';
import { FormGrid } from '../AdminForm';
import { reportText, TAG_CATEGORIES, type DerpiTagRow, type TagForm } from './model';
import type { Feedback } from './resources';
import TagSuggestField from './TagSuggestField';
import TranslationDesk from './TranslationDesk';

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
  onUploadingChange,
  lockSensitive = false,
  onChange,
}: {
  prefix: string;
  form: TagForm;
  errors: TagFormErrors;
  busy: boolean;
  creating: boolean;
  onUploadingChange: (uploading: boolean) => void;
  lockSensitive?: boolean;
  onChange: (next: Partial<TagForm>) => void;
}) {
  const translation = (
    <Input
      id={`${prefix}-cn`}
      label="中文翻译"
      value={form.translations}
      readOnly={busy}
      placeholder="例如：紫悦，暮光闪闪，ts"
      helper="第一个是主译名，其余为别名，用逗号分隔"
      onChange={(event) => onChange({ translations: event.target.value })}
    />
  );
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
          translation
        )}
        <Select
          label="分类"
          value={form.category}
          options={
            TAG_CATEGORIES.some((o) => o.value === form.category)
              ? TAG_CATEGORIES
              : [...TAG_CATEGORIES, { value: form.category, label: form.category }]
          }
          disabled={busy}
          onChange={(category) => onChange({ category })}
        />
      </FormGrid>
      {creating && translation}
      <TranslationDesk key={form.en} form={form} busy={busy} onChange={onChange} />
      {/* Markdown, rendered by `MarkdownRenderer` wherever the entry is read. */}
      <div>
        <p className="mb-2 text-body-m text-on-surface">标签简介</p>
        <MarkdownEditor
          size="compact"
          label="标签简介"
          value={form.description}
          disabled={busy}
          onUploadingChange={onUploadingChange}
          placeholder="例如：该角色首次登场于第一季…"
          onChange={(description) => onChange({ description })}
        />
      </div>
      {form.flags && (
        <div className="divide-y divide-outline-variant rounded-lg bg-surface-container-low px-4">
          {(
            [
              ['original_translation', '原创翻译', '用于作品名、原创角色和画师等译名'],
              ['sensitive', '敏感标签', '从公开词库查询和标签联想中隐藏'],
              ['restricted', '限制级标签', '参与内容筛选，与敏感标记相互独立'],
            ] as const
          ).map(([key, label, description]) => (
            <div key={key} className="py-3">
              <ToggleSwitch
                layout="row"
                label={label}
                description={key === 'sensitive' && lockSensitive ? '仅管理员可以取消敏感标记' : description}
                checked={!!form.flags?.[key]}
                disabled={busy || (key === 'sensitive' && lockSensitive)}
                onChange={(value) => onChange({ flags: { restricted: false, ...form.flags, [key]: value } })}
              />
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/** The feedback a save will close, shown above the fields while it is being handled. */
export function WorkOrderNote({
  workOrder,
  note,
  onNote,
  busy,
  onUse,
}: {
  workOrder: Feedback;
  note: string;
  onNote: (value: string) => void;
  busy: boolean;
  onUse: (suggestion: string) => void;
}) {
  const { reason, suggestion } = reportText(workOrder);
  return (
    <Card variant="filled" padding="sm" className="space-y-3">
      <div className="min-w-0">
        <p className="text-label-l tabular-nums text-on-surface wrap-anywhere">
          正在处理反馈 #{workOrder.id} · {workOrder.username || '访客'}
        </p>
        {reason && (
          <p className="mt-1 whitespace-pre-wrap wrap-anywhere text-body-m text-on-surface-variant">{reason}</p>
        )}
      </div>
      {suggestion && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 grow text-body-m wrap-anywhere">建议译名：{suggestion}</span>
          <Button
            type="button"
            variant="tonal"
            size="xs"
            disabled={busy}
            icon={<MdArrowDownward />}
            onClick={() => onUse(suggestion)}
          >
            填入中文翻译
          </Button>
        </div>
      )}
      <Input
        label="审核备注（选填）"
        value={note}
        maxLength={1000}
        readOnly={busy}
        helper="仅审核人员可见。保存词条时一并采纳这条反馈。"
        onChange={(event) => onNote(event.target.value)}
      />
    </Card>
  );
}

'use client';

import { useEffect, useState } from 'react';
import { MdHistory } from 'react-icons/md';
import WikiReference from './WikiReference';
import RatingAdvice from './RatingAdvice';
import Button from '@/components/Button';
import InlineEditorPanel from '@/components/InlineEditorPanel';
import SectionHeading from '@/components/SectionHeading';
import { AdminForm, AdminNote, FormActions } from '../AdminForm';
import TagFields, { WorkOrderNote } from './TagFields';
import {
  applyWiki,
  tagFormOf,
  tagSavePayload,
  withSuggestion,
  type GlossaryTag,
  type TagForm,
  type TagSave,
} from './model';
import type { Feedback } from './resources';

export function tagEditorId(tagId: number) {
  return `glossary-inline-${tagId}-editor`;
}

/**
 * One entry's editor, under its row. A save sends the original editor's body
 * (`tagSavePayload`), `restricted` and the row's revision carried through; 查看编辑历史 opens the entry's history.
 */
export default function TagEditor({
  token,
  tag,
  admin,
  closing,
  saving,
  deleting,
  workOrder,
  compareWiki,
  onSave,
  onCancel,
  onExitComplete,
  onDirtyChange,
  onHistory,
}: {
  token: string;
  tag: GlossaryTag;
  admin: boolean;
  closing: boolean;
  saving: boolean;
  deleting: boolean;
  workOrder: Feedback | null;
  compareWiki?: boolean;
  onSave: (payload: TagSave, note: string) => void;
  onCancel: () => void;
  onExitComplete: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onHistory: () => void;
}) {
  const [original] = useState(tag);
  const stale = original.revision !== tag.revision;
  const [note, setNote] = useState('');
  const [form, setForm] = useState<TagForm>(() => tagFormOf(original));
  const [uploading, setUploading] = useState(false);
  const initial = tagFormOf(original);
  const dirty =
    uploading ||
    !!note.trim() ||
    (Object.keys(initial) as (keyof TagForm)[]).some((key) =>
      key === 'flags'
        ? initial.flags?.restricted !== form.flags?.restricted ||
          !!initial.flags?.original_translation !== !!form.flags?.original_translation ||
          !!initial.flags?.sensitive !== !!form.flags?.sensitive
        : initial[key] !== form[key],
    );
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  const submit = () => {
    if (uploading || closing || saving || deleting || stale) return;
    onSave(tagSavePayload(form, original), note);
  };

  return (
    <InlineEditorPanel
      id={tagEditorId(tag.id)}
      label={`编辑标签 ${tag.en}`}
      isClosing={closing}
      onExitComplete={onExitComplete}
      onEscape={saving ? undefined : onCancel}
    >
      {/* The panel is the named region (编辑标签 …); the form inside it is not a second one (G4-031). */}
      <AdminForm onSubmit={submit} className="max-w-none">
        <SectionHeading
          as="h3"
          aside={dirty ? '未保存' : undefined}
          actions={
            <Button
              type="button"
              variant="text"
              size="xs"
              icon={<MdHistory />}
              onClick={onHistory}
              disabled={!!tag.sensitive && !admin}
            >
              查看编辑历史
            </Button>
          }
        >
          <span className="min-w-0 select-text font-mono wrap-anywhere">{tag.en}</span>
        </SectionHeading>
        {stale && !saving && !closing && (
          <AdminNote tone="warning">标签已更新。请保留需要的改动，收起后重新编辑。</AdminNote>
        )}
        {workOrder && (
          <WorkOrderNote
            workOrder={workOrder}
            note={note}
            onNote={setNote}
            busy={saving}
            onUse={(suggestion) =>
              setForm((previous) => ({
                ...previous,
                translations: withSuggestion(previous.translations, suggestion),
              }))
            }
          />
        )}
        {!closing && (
          <WikiReference
            key={'wiki:' + original.en}
            token={token}
            en={original.en}
            expanded={!!compareWiki}
            busy={saving || deleting || stale}
            form={form}
            onUse={(entry, part) => setForm((prev) => applyWiki(prev, entry, part))}
          />
        )}
        <TagFields
          lockSensitive={!admin && !!original.sensitive}
          prefix={`glossary-${tag.id}`}
          form={form}
          errors={{}}
          busy={saving || deleting || (closing && uploading)}
          creating={false}
          onUploadingChange={setUploading}
          onChange={(next) => setForm((previous) => ({ ...previous, ...next }))}
        />
        {!closing && <RatingAdvice key={original.en} token={token} tag={original.en} />}
        <FormActions>
          <Button type="button" variant="text" onClick={onCancel} disabled={saving}>
            取消
          </Button>
          <Button
            type="submit"
            variant="filled"
            disabled={stale || deleting}
            loading={saving || uploading}
            aria-description={uploading ? '正在上传图片…' : undefined}
          >
            保存
          </Button>
        </FormActions>
      </AdminForm>
    </InlineEditorPanel>
  );
}

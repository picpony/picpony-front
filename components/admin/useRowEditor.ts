'use client';

import { useCallback, useRef, useState } from 'react';
import { captureInlineEditorLayout, editorReturnFocus } from '@/components/InlineEditorPanel';
import type { useConfirm } from '@/components/ConfirmDialog';

/** Every route out of an editable row shares its save lock and discard question. Keep the
 * clean path synchronous: the opening capture needs the position at the original press. */
export function useRowEditor(
  confirmThen: ReturnType<typeof useConfirm>['confirmThen'],
  saving: (id: number) => boolean,
  describe: (id: number) => string,
) {
  const [editing, setEditing] = useState<{ id: number; closing: boolean } | null>(null);
  const dirty = useRef(false);
  const setDirty = useCallback((value: boolean) => {
    dirty.current = value;
  }, []);

  const guard = (proceed: () => void, closing = false) => {
    if (editing && saving(editing.id)) return;
    if (!editing || editing.closing || !dirty.current) {
      proceed();
      return;
    }
    confirmThen('确认放弃修改', `确定要放弃对${describe(editing.id)}的修改吗？`, proceed, {
      tone: 'danger',
      confirmLabel: '放弃修改',
      returnFocus: closing ? editorReturnFocus() : undefined,
    });
  };

  const openEditor = (row: { id: number }, trigger: HTMLElement) => {
    guard(() => {
      captureInlineEditorLayout(trigger);
      if (editing?.id !== row.id) dirty.current = false;
      setEditing({ id: row.id, closing: false });
    });
  };

  const closeEditor = () => {
    if (editing) guard(() => setEditing({ ...editing, closing: true }), true);
  };

  return { editing, setEditing, setDirty, openEditor, closeEditor, guard };
}

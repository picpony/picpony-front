'use client';

import { useRef, useState } from 'react';
import {
  MdAdd,
  MdArrowDownward,
  MdArrowUpward,
  MdCreateNewFolder,
  MdDeleteOutline,
  MdDriveFileMove,
  MdEdit,
} from 'react-icons/md';
import Button from '@/components/Button';
import { useConfirm, usePrompt } from '@/components/ConfirmDialog';
import IconButton from '@/components/IconButton';
import { GroupMenu } from '@/components/groups/GroupRow';
import Menu from '@/components/Menu';
import SwapContent from '@/components/SwapContent';
import { showToast } from '@/components/Toast';
import {
  ALL,
  UNFILED,
  MAX_FOLDER_NAME,
  MAX_QUICK_FOLDERS,
  moveShortcuts,
  normalizeFolderName,
  type QuickTagFolder,
} from '@/lib/quickTagFolders';
import type { useQuickTags } from './useQuickTags';

export type QuickTags = ReturnType<typeof useQuickTags>;

export function ShortcutOptions({
  quick,
  active,
  editing,
  onChange,
}: {
  quick: QuickTags;
  active?: QuickTagFolder;
  editing: boolean;
  onChange: (name: string) => void;
}) {
  const { save, placement } = quick;
  const { prompt, promptDialog } = usePrompt();
  const { confirm, confirmDialog } = useConfirm();
  const above = placement === 'above';
  const select = async (action: string) => {
    if (action === 'position') {
      save({ placement: above ? 'below' : 'above' });
      return;
    }
    if (!active) return;
    let input: string | null = null;
    if (action === 'rename') {
      input = await prompt({ title: '重命名分组', label: '分组名称', defaultValue: active.name, rows: 1 });
      if (!input) return;
    } else if (
      action !== 'delete' ||
      !(await confirm({
        title: '确认删除分组',
        message: `确定要删除分组「${active.name}」吗？其中的快捷标签将移回未分组。`,
      }))
    ) {
      return;
    }

    // The dialog may have outlived a sync. Resolve its source and validate the name at commit time.
    let target: string | undefined;
    const saved = save(({ folders }) => {
      const current = folders.find((folder) => folder.name === active.name);
      if (!current) {
        showToast('此分组已删除或重命名', 'info');
        return {};
      }
      if (action === 'delete') {
        target = ALL;
        return { folders: folders.filter((folder) => folder !== current) };
      }
      const name = validName(input, folders, current);
      if (!name || name === current.name) return {};
      target = name;
      return { folders: folders.map((folder) => (folder === current ? { ...folder, name } : folder)) };
    });
    if (saved && target) onChange(target);
  };
  return (
    <>
      <GroupMenu
        label="快捷标签选项"
        items={[
          {
            value: 'position',
            label: above ? '移到搜索框下方' : '移到搜索框上方',
            icon: above ? <MdArrowDownward /> : <MdArrowUpward />,
          },
          ...(active && editing
            ? [
                { value: 'rename', label: '重命名分组', icon: <MdEdit /> },
                { value: 'delete', label: '删除分组', icon: <MdDeleteOutline />, destructive: true },
              ]
            : []),
        ]}
        onSelect={(action) => void select(action)}
      />
      {promptDialog}
      {confirmDialog}
    </>
  );
}

function validName(input: string | null, folders: QuickTagFolder[], previous?: QuickTagFolder) {
  if (!input) return null;
  const name = normalizeFolderName(input);
  if (!name || name.length > MAX_FOLDER_NAME) showToast(`分组名称需为 1 至 ${MAX_FOLDER_NAME} 个字符`, 'info');
  else if (
    name === ALL ||
    name === UNFILED ||
    folders.some((item) => item !== previous && item.name.toLowerCase() === name.toLowerCase())
  ) {
    showToast('分组名称已存在，请换一个名称', 'info');
  } else return name;
  return null;
}

/** Mark tags in the list, then move them together. A new folder accepts the same selection. */
export function FolderActions({
  quick,
  marked,
  onChange,
  onClear,
  onRemove,
}: {
  quick: QuickTags;
  marked: string[];
  onChange: (name: string) => void;
  onClear: () => void;
  onRemove: () => void;
}) {
  const { folders, save } = quick;
  const [open, setOpen] = useState(false);
  const moveButton = useRef<HTMLButtonElement>(null);
  const { prompt, promptDialog } = usePrompt();
  const full = folders.length >= MAX_QUICK_FOLDERS;
  const move = async (target: string) => {
    const create = target === '';
    const input = create
      ? await prompt({
          title: '新建分组',
          label: '分组名称',
          placeholder: '例如：风景、角色',
          rows: 1,
          confirmLabel: '创建',
        })
      : target;
    if (!input) return;
    let destination: string | undefined;
    const saved = save(({ folders, order }) => {
      if (marked.some((key) => !order.includes(key))) {
        showToast('所选快捷标签已变更，请重新选择', 'info');
        return {};
      }
      if (create) {
        if (folders.length >= MAX_QUICK_FOLDERS) {
          showToast(`最多创建 ${MAX_QUICK_FOLDERS} 个分组`, 'info');
          return {};
        }
        const name = validName(input, folders);
        if (!name) return {};
        destination = name;
        return { folders: moveShortcuts([...folders, { name, tags: [] }], marked, name) };
      }
      if (target !== UNFILED && !folders.some((folder) => folder.name === target)) {
        showToast('此分组已删除或重命名', 'info');
        return {};
      }
      destination = target;
      return { folders: moveShortcuts(folders, marked, target === UNFILED ? null : target) };
    });
    if (!saved || !destination) return;
    onChange(destination);
    if (!create) showToast(`已将 ${marked.length} 项移至「${destination}」`, 'success');
  };
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 pointer-coarse:gap-4">
        {/* Only the primary command changes in place. Never squeeze a departing batch
            toolbar into the width of the create button. */}
        <SwapContent contentKey={marked.length ? 'batch' : 'create'} className="[&>div]:flex">
          {marked.length ? (
            <Button
              ref={moveButton}
              size="xs"
              variant="tonal"
              icon={<MdDriveFileMove />}
              aria-haspopup="menu"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            >
              移动 {marked.length} 项
            </Button>
          ) : (
            <Button size="xs" variant="text" icon={<MdCreateNewFolder />} disabled={full} onClick={() => void move('')}>
              新建分组
            </Button>
          )}
        </SwapContent>
        {marked.length > 0 && (
          <>
            <Menu
              open={open}
              anchorRef={moveButton}
              aria-label="移至分组"
              onClose={() => setOpen(false)}
              items={[
                { value: '', label: '新建分组', icon: <MdAdd />, disabled: full },
                ...folders.map(({ name }) => ({ value: name, label: name })),
                { value: UNFILED, label: UNFILED },
              ]}
              onSelect={(target) => void move(target)}
            />
            <IconButton
              size="sm"
              variant="danger-text"
              className="animate-fade-in"
              icon={<MdDeleteOutline />}
              aria-label={`移除 ${marked.length} 个快捷标签`}
              tooltip="移除所选标签"
              onClick={onRemove}
            />
            <Button size="xs" variant="text" className="animate-fade-in" onClick={onClear}>
              取消
            </Button>
          </>
        )}
      </div>
      {promptDialog}
    </>
  );
}

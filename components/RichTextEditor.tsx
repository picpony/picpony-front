'use client';

import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from 'react';
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react';
import { closeHistory } from '@tiptap/pm/history';
import { NodeSelection } from '@tiptap/pm/state';
import {
  MdFormatAlignCenter,
  MdFormatAlignLeft,
  MdFormatAlignRight,
  MdFormatBold,
  MdFormatColorFill,
  MdFormatColorText,
  MdFormatClear,
  MdFormatItalic,
  MdFormatListBulleted,
  MdFormatListNumbered,
  MdFormatQuote,
  MdFormatStrikethrough,
  MdFormatUnderlined,
  MdCode,
  MdImage,
  MdInsertLink,
  MdRedo,
  MdTableChart,
  MdUndo,
} from 'react-icons/md';
import { htmlToBBCode, bbcodeToHtml } from '@/lib/bbcode';
import { readToken } from '@/lib/hooks';
import { showToast } from '@/components/Toast';
import { getAssetUrl } from '@/lib/utils';
import {
  mediaPreview,
  mediaWithoutPreview,
  previewMediaText,
  rememberMediaPreview,
  storedMediaText,
} from '@/lib/mediaPreview';
import { ICON } from '@/lib/icons';
import { useTooltip } from '@/components/Tooltip';
import RichTextEditorPanels, {
  type EditorFormPanel,
  type RichTextEditorPanelsHandle,
} from '@/components/RichTextEditorPanels';
import FollowHeight from '@/components/FollowHeight';
import { richTextExtensions, markdownExtensions } from '@/components/richTextExtensions';
import { uploadForumPicture } from '@/lib/forumImages';
import {
  EDITOR_MIN_HEIGHT,
  EDITOR_FRAME_CLASS_NAME,
  EDITOR_TOOLBAR_CLASS_NAME,
  type RichTextEditorHandle,
  type RichTextEditorSize,
} from '@/components/RichTextEditorShell';
import './RichTextEditor.css';

export type { RichTextEditorHandle, RichTextEditorSize };

interface RichTextEditorProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  enableImageUpload?: boolean;
  getToken?: () => string | null;
  /** The editing area's accessible name. Defaults to the placeholder, which is not a name. */
  label?: string;
  /** The editing area's height — see `RichTextEditorSize`. */
  size?: RichTextEditorSize;
  /**
   * What `value` is written in and read back as: BBCode, the forum posts' format, or Markdown,
   * which `MarkdownRenderer` reads. Defaults to `bbcode`.
   */
  format?: RichTextEditorFormat;
  /** The field is in error: the boundary takes the error role, like a field’s focus indicator. */
  invalid?: boolean;
  /** The id of the line that describes the field — its error, usually. */
  describedBy?: string;
  handleRef?: Ref<RichTextEditorHandle>;
  /** Each uploaded picture's stored `/api/v1/media/<asset>` path. */
  onUploaded?: (path: string) => void;
  /** Whether a picture is uploading, for a caller that must not submit half a message. */
  onUploadingChange?: (uploading: boolean) => void;
}

const FULL_TOOLBAR = [
  'bold',
  'italic',
  'underline',
  'through',
  '|',
  'color',
  'bgColor',
  'clearStyle',
  '|',
  'header2',
  'header3',
  '|',
  'bulletedList',
  'numberedList',
  '|',
  'justifyLeft',
  'justifyCenter',
  'justifyRight',
  '|',
  'insertLink',
  'group-image',
  'insertTable',
  '|',
  'undo',
  'redo',
] as const;

/** The Markdown tools: what Markdown has — quotes and code, no colour, alignment or underline. */
const MARKDOWN_TOOLBAR = [
  'bold',
  'italic',
  'through',
  '|',
  'header2',
  'header3',
  '|',
  'bulletedList',
  'numberedList',
  'blockquote',
  'codeBlock',
  '|',
  'insertLink',
  'group-image',
  'insertTable',
  '|',
  'undo',
  'redo',
] as const;

/** Which Markdown tools stay on the row when it cannot hold them all, most wanted first. */
const MARKDOWN_PRIORITY = [
  'bold',
  'group-image',
  'insertLink',
  'italic',
  'bulletedList',
  'through',
  'undo',
  'numberedList',
  'header2',
  'blockquote',
  'insertTable',
  'redo',
  'header3',
  'codeBlock',
];

export type RichTextEditorFormat = 'bbcode' | 'markdown';

/** Which BBCode tools stay on the row when it cannot hold them all, most wanted first (R6-044). */
const PRIORITY = [
  'bold',
  'group-image',
  'insertLink',
  'italic',
  'bulletedList',
  'color',
  'through',
  'undo',
  'numberedList',
  'underline',
  'header2',
  'insertTable',
  'bgColor',
  'justifyCenter',
  'redo',
  'header3',
  'justifyLeft',
  'justifyRight',
  'clearStyle',
];

/** Each format's toolbar and the tools it keeps first, in reading order. */
const TOOLBARS = {
  bbcode: { keys: FULL_TOOLBAR, priority: PRIORITY },
  markdown: { keys: MARKDOWN_TOOLBAR, priority: MARKDOWN_PRIORITY },
};

/** What each tool is announced and labelled by. */
const MENU_LABELS: Record<string, string> = {
  bold: '加粗',
  italic: '斜体',
  underline: '下划线',
  through: '删除线',
  color: '文字颜色',
  bgColor: '背景颜色',
  clearStyle: '清除格式',
  header2: '标题',
  header3: '小标题',
  bulletedList: '无序列表',
  numberedList: '有序列表',
  justifyLeft: '左对齐',
  justifyCenter: '居中',
  justifyRight: '右对齐',
  blockquote: '引用',
  codeBlock: '代码块',
  insertLink: '插入链接',
  'group-image': '插入图片',
  uploadImage: '上传图片',
  insertImage: '网络图片',
  deleteImage: '删除图片',
  insertTable: '插入表格',
  undo: '撤销',
  redo: '重做',
  editLink: '修改链接',
  unLink: '取消链接',
  viewLink: '打开链接',
  tableHeader: '切换表头',
  insertTableRow: '插入行',
  deleteTableRow: '删除行',
  insertTableCol: '插入列',
  deleteTableCol: '删除列',
  deleteTable: '删除表格',
};

/** Toggles report a pressed state; one-shot commands and panel triggers do not. */
const TOGGLES = new Set([
  'bold',
  'italic',
  'underline',
  'through',
  'header2',
  'header3',
  'bulletedList',
  'numberedList',
  'justifyLeft',
  'justifyCenter',
  'justifyRight',
  'blockquote',
  'codeBlock',
]);

const PANEL_TOOLS = new Set(['color', 'bgColor', 'group-image', 'insertTable', 'insertLink']);

/* The toolbar's palette: the greys, hues and tints the editor has always offered, on the
   5-column grid the colour panel's arrow keys follow. */
const EDITOR_COLORS = [
  '#000000',
  '#262626',
  '#595959',
  '#8c8c8c',
  '#bfbfbf',
  '#e13c39',
  '#e75f33',
  '#eb903a',
  '#f5db4d',
  '#72c040',
  '#59bfc0',
  '#4290f7',
  '#3658e2',
  '#6a39c9',
  '#d84493',
  '#ffa39e',
  '#ffbb96',
  '#ffd591',
  '#fffb8f',
  '#b7eb8f',
  '#87e8de',
  '#91d5ff',
  '#adc6ff',
  '#d3adf7',
  '#ffadd2',
];

/* Geometry shared with RichTextEditor.css: a tool is a max(32px, touch floor) square — one that
   opens a panel carries an arrow and is at least 60px wide — 2px apart; a divider is 1px with 2px
   either side; the bar sits 4px in from its edges. */
const TOOL_GAP = 2;
const DIVIDER = 5;
const BAR_PADDING = 8;
const PANEL_TOOL_MIN = 60;

interface ToolbarPlan {
  keys: readonly string[];
  /** Whether the row holds less than every tool, so 更多 is offered. */
  overflow: boolean;
}

const widthOf = (key: string, tool: number) => (PANEL_TOOLS.has(key) ? Math.max(tool, PANEL_TOOL_MIN) : tool);

/** The width a run of tools takes on one row, its gaps and dividers included. */
function runWidth(keys: readonly string[], tool: number): number {
  let width = 0;
  let items = 0;
  for (const key of keys) {
    if (key === '|') width += DIVIDER;
    else width += widthOf(key, tool);
    items += 1;
  }
  return width + Math.max(0, items - 1) * TOOL_GAP;
}

/**
 * The tools for a row `width` wide. Everything, with its dividers, when it fits; else everything
 * without them; else — collapsed — the most wanted that fit beside the 更多 toggle, in reading
 * order, and — expanded — everything, wrapping onto as many rows as it takes.
 */
function planToolbar(
  keys: readonly string[],
  priority: readonly string[],
  width: number,
  tool: number,
  expanded: boolean,
): ToolbarPlan {
  const buttons = keys.filter((key) => key !== '|');
  const inner = width - BAR_PADDING;
  if (runWidth(keys, tool) <= inner) return { keys, overflow: false };
  if (runWidth(buttons, tool) <= inner) return { keys: buttons, overflow: false };
  if (expanded) return { keys, overflow: true };
  const room = inner - (tool + BAR_PADDING / 2 + TOOL_GAP);
  const chosen = new Set<string>();
  for (const key of priority) {
    const next = [...chosen, key];
    if (chosen.size > 0 && runWidth(next, tool) > room) break;
    chosen.add(key);
  }
  return { keys: buttons.filter((key) => chosen.has(key)), overflow: true };
}

/** The tool size in px: 32dp, or the touch floor under a finger. */
function toolSize(shell: HTMLElement): number {
  const floor = parseFloat(getComputedStyle(shell).getPropertyValue('--touch-floor'));
  return Math.max(32, Number.isFinite(floor) ? floor : 0);
}

const GLYPHS: Record<string, ReactNode> = {
  bold: <MdFormatBold />,
  italic: <MdFormatItalic />,
  underline: <MdFormatUnderlined />,
  through: <MdFormatStrikethrough />,
  color: <MdFormatColorText />,
  bgColor: <MdFormatColorFill />,
  clearStyle: <MdFormatClear />,
  header2: <span className="rich-text-tool-letter">H2</span>,
  header3: <span className="rich-text-tool-letter">H3</span>,
  bulletedList: <MdFormatListBulleted />,
  numberedList: <MdFormatListNumbered />,
  justifyLeft: <MdFormatAlignLeft />,
  justifyCenter: <MdFormatAlignCenter />,
  justifyRight: <MdFormatAlignRight />,
  blockquote: <MdFormatQuote />,
  codeBlock: <MdCode />,
  insertLink: <MdInsertLink />,
  'group-image': <MdImage />,
  insertTable: <MdTableChart />,
  undo: <MdUndo />,
  redo: <MdRedo />,
};

type MarkdownConverter = typeof import('@/lib/markdown');

/** The editor's content in its format, every picture's Blob URL preview back to its stored path. */
function editorValue(editor: Editor, markdown: MarkdownConverter | null): string {
  return storedMediaText(markdown ? markdown.docToMarkdown(editor.getJSON()) : htmlToBBCode(editor.getHTML()));
}

/** The toolbar uses a popover and the text link uses a dialog. Both edit the same selection. */
function openLinkPanel(
  current: Editor,
  panels: RichTextEditorPanelsHandle,
  href: string,
  target: Pick<EditorFormPanel, 'anchor' | 'returnFocus' | 'restore' | 'popover'>,
) {
  const openForm = () => {
    const { from, to, empty } = current.state.selection;
    const selected = empty ? '' : current.state.doc.textBetween(from, to, ' ');
    const key = href ? 'editLink' : 'insertLink';
    const address = { label: '链接地址', value: href, required: true, url: true };
    panels.open({
      ...target,
      kind: 'form',
      key,
      title: MENU_LABELS[key],
      fields: href ? [address] : [{ label: '链接文本', value: selected }, address],
      submit: (values) => {
        const [label, url] = href ? ['', values[0]] : values;
        const chain = current
          .chain()
          .focus()
          .command(({ tr }) => {
            // Undo the link without also undoing the text typed just before opening the form.
            closeHistory(tr);
            return true;
          });
        // Keep existing formatting unless the writer explicitly replaces the label.
        if (href || (!empty && (!label || label === selected.trim()))) {
          chain.extendMarkRange('link').setLink({ href: url }).run();
          return;
        }
        chain
          .insertContent({
            type: 'text',
            text: label || url,
            marks: [{ type: 'link', attrs: { href: url } }],
          })
          .run();
      },
    });
  };

  if (!href) return openForm();
  panels.context({
    kind: 'context',
    key: 'link',
    title: '链接操作',
    anchor: target.anchor,
    items: [
      { value: 'editLink', label: MENU_LABELS.editLink },
      { value: 'viewLink', label: MENU_LABELS.viewLink },
      { value: 'unLink', label: MENU_LABELS.unLink, destructive: true },
    ],
    select: (action) => {
      if (action === 'viewLink') window.open(href, '_blank', 'noopener,noreferrer');
      else if (action === 'unLink') current.chain().focus().extendMarkRange('link').unsetLink().run();
      else openForm();
    },
    dismiss: () => {},
  });
}

/**
 * Opens the panel a tool asks for. The editor and the panels handle come from the caller: every
 * panel's commands close over them, and the file picker is the shell's hidden input.
 */
function openEditorPanel(
  current: Editor,
  panels: RichTextEditorPanelsHandle,
  key: string,
  anchor: HTMLElement,
  pickFile: () => void,
  uploadDisabled: boolean,
) {
  const returnFocus = () => (current.isEditable ? current.view.dom : null);
  const restore = () => {
    const active = document.activeElement;
    if (current.isEditable && (active === document.body || active === anchor)) current.commands.focus();
  };

  if (key === 'color' || key === 'bgColor') {
    const attribute = key === 'color' ? 'color' : 'backgroundColor';
    panels.open({
      kind: 'color',
      key,
      title: MENU_LABELS[key],
      anchor,
      colors: EDITOR_COLORS,
      value: String(current.getAttributes('textStyle')[attribute] ?? ''),
      pick: (color) => {
        const chain = current.chain().focus();
        if (color) chain.setMark('textStyle', { [attribute]: color }).run();
        else
          chain
            .setMark('textStyle', { [attribute]: null })
            .removeEmptyTextStyle()
            .run();
      },
    });
    return;
  }

  if (key === 'insertLink') {
    const href = String(current.getAttributes('link').href ?? '');
    openLinkPanel(current, panels, href, { anchor, returnFocus, restore, popover: true });
    return;
  }

  if (key === 'group-image') {
    if (current.state.selection instanceof NodeSelection) {
      panels.context({
        kind: 'context',
        key,
        title: '图片操作',
        anchor,
        items: [
          { value: 'deleteImage', label: MENU_LABELS.deleteImage, destructive: true },
          { value: 'uploadImage', label: MENU_LABELS.uploadImage },
          { value: 'insertImage', label: MENU_LABELS.insertImage },
        ],
        select: (action) => {
          if (action === 'deleteImage') current.chain().focus().deleteSelection().run();
          else if (action === 'uploadImage') pickFile();
          else openEditorPanel(current, panels, 'insertImage', anchor, pickFile, uploadDisabled);
        },
        dismiss: () => {},
      });
      return;
    }
    panels.open({
      kind: 'image',
      key,
      title: MENU_LABELS['group-image'],
      anchor,
      uploadDisabled,
      select: (action) => {
        if (action === 'uploadImage') pickFile();
        else openEditorPanel(current, panels, 'insertImage', anchor, pickFile, uploadDisabled);
      },
    });
    return;
  }

  if (key === 'insertImage') {
    panels.open({
      kind: 'form',
      key,
      title: MENU_LABELS.insertImage,
      anchor,
      returnFocus,
      restore,
      fields: [
        { label: '图片地址', value: '', required: true, url: true },
        { label: '图片描述（选填）', value: '', required: false },
      ],
      submit: (values) => {
        current.chain().focus().setImage({ src: values[0], alt: values[1] }).run();
      },
    });
    return;
  }

  if (key === 'insertTable') {
    if (current.isActive('table')) {
      const can = current.can();
      panels.context({
        kind: 'context',
        key,
        title: '表格操作',
        anchor,
        items: [
          { value: 'insertTableRow', label: MENU_LABELS.insertTableRow, disabled: !can.addRowAfter() },
          { value: 'insertTableCol', label: MENU_LABELS.insertTableCol, disabled: !can.addColumnAfter() },
          {
            value: 'deleteTableRow',
            label: MENU_LABELS.deleteTableRow,
            disabled: !can.deleteRow(),
            destructive: true,
          },
          {
            value: 'deleteTableCol',
            label: MENU_LABELS.deleteTableCol,
            disabled: !can.deleteColumn(),
            destructive: true,
          },
          { value: 'tableHeader', label: MENU_LABELS.tableHeader },
          { value: 'deleteTable', label: MENU_LABELS.deleteTable, destructive: true },
        ],
        select: (action) => {
          const chain = current.chain().focus();
          if (action === 'insertTableRow') chain.addRowAfter().run();
          else if (action === 'insertTableCol') chain.addColumnAfter().run();
          else if (action === 'deleteTableRow') chain.deleteRow().run();
          else if (action === 'deleteTableCol') chain.deleteColumn().run();
          else if (action === 'tableHeader') chain.toggleHeaderRow().run();
          else chain.deleteTable().run();
        },
        dismiss: () => {},
      });
      return;
    }
    panels.open({
      kind: 'table',
      key,
      title: MENU_LABELS.insertTable,
      anchor,
      rows: 3,
      cols: 3,
      submit: (rows, cols) => {
        current.chain().focus().insertTable({ rows, cols, withHeaderRow: true }).run();
      },
    });
  }
}

/**
 * Mirrors the selection into the contextual panel: a caret inside a link, a selected picture or
 * a cell inside a table opens that node's actions at the node itself; anything else closes it.
 */
function syncEditorContext(current: Editor, panels: RichTextEditorPanelsHandle) {
  const anchorOf = (selector: string) => {
    const at = current.view.domAtPos(current.state.selection.from);
    const node = at.node instanceof Element ? at.node : at.node.parentElement;
    return node?.closest<HTMLElement>(selector) ?? null;
  };

  if (current.isActive('link')) {
    const anchor = anchorOf('a');
    const href = String(current.getAttributes('link').href ?? '');
    if (!anchor || !href) panels.context(null);
    else
      openLinkPanel(current, panels, href, {
        anchor,
        returnFocus: () => (current.isEditable ? current.view.dom : null),
      });
    return;
  }

  if (current.state.selection instanceof NodeSelection) {
    const anchor = current.view.nodeDOM(current.state.selection.from) as HTMLElement | null;
    if (!anchor) {
      panels.context(null);
      return;
    }
    panels.context({
      kind: 'context',
      key: 'image',
      title: '图片操作',
      anchor,
      items: [{ value: 'deleteImage', label: MENU_LABELS.deleteImage, destructive: true }],
      select: (action) => {
        if (action === 'deleteImage') current.chain().focus().deleteSelection().run();
      },
      dismiss: () => {},
    });
    return;
  }

  if (current.isActive('table')) {
    const anchor = anchorOf('table');
    if (!anchor) {
      panels.context(null);
      return;
    }
    const can = current.can();
    panels.context({
      kind: 'context',
      key: 'table',
      title: '表格操作',
      anchor,
      items: [
        { value: 'insertTableRow', label: MENU_LABELS.insertTableRow, disabled: !can.addRowAfter() },
        { value: 'insertTableCol', label: MENU_LABELS.insertTableCol, disabled: !can.addColumnAfter() },
        { value: 'deleteTableRow', label: MENU_LABELS.deleteTableRow, disabled: !can.deleteRow(), destructive: true },
        {
          value: 'deleteTableCol',
          label: MENU_LABELS.deleteTableCol,
          disabled: !can.deleteColumn(),
          destructive: true,
        },
        { value: 'tableHeader', label: MENU_LABELS.tableHeader },
        { value: 'deleteTable', label: MENU_LABELS.deleteTable, destructive: true },
      ],
      select: (action) => {
        const chain = current.chain().focus();
        if (action === 'insertTableRow') chain.addRowAfter().run();
        else if (action === 'insertTableCol') chain.addColumnAfter().run();
        else if (action === 'deleteTableRow') chain.deleteRow().run();
        else if (action === 'deleteTableCol') chain.deleteColumn().run();
        else if (action === 'tableHeader') chain.toggleHeaderRow().run();
        else chain.deleteTable().run();
      },
      dismiss: () => {},
    });
    return;
  }

  panels.context(null);
}

// Frequent tools keep their icons still; the shared wave and toggle state carry the press.
const TOOL_FEEDBACK =
  'state-layer transition-icon-button focus-visible:outline-hidden focus-visible:inset-ring-2 focus-visible:focus-ring-inset disabled:disabled-content';

function ToolButton({
  toolKey,
  active,
  disabled,
  onActivate,
}: {
  toolKey: string;
  active?: boolean;
  disabled?: boolean;
  onActivate: (anchor: HTMLElement) => void;
}) {
  const label = MENU_LABELS[toolKey] ?? '编辑器工具栏操作';
  const imageMenu = toolKey === 'group-image';
  const { anchorRef, anchorProps, tooltip } = useTooltip(disabled ? undefined : label);
  return (
    <>
      <button
        ref={(node) => {
          anchorRef.current = node;
        }}
        {...anchorProps}
        type="button"
        data-toolbar-tool={toolKey}
        data-ripple=""
        className={TOOL_FEEDBACK}
        aria-label={label}
        aria-pressed={TOGGLES.has(toolKey) ? active : undefined}
        aria-haspopup={imageMenu ? 'menu' : PANEL_TOOLS.has(toolKey) ? 'dialog' : undefined}
        disabled={disabled}
        onKeyDown={(event) => {
          if (!imageMenu || event.key !== 'ArrowDown') return;
          event.preventDefault();
          if (!event.repeat && event.currentTarget.getAttribute('aria-expanded') !== 'true')
            onActivate(event.currentTarget);
        }}
        onClick={(event) => onActivate(event.currentTarget)}
      >
        {GLYPHS[toolKey]}
      </button>
      {tooltip}
    </>
  );
}

interface ToolState {
  /* What a tool's own disabled state is read from. It is selected like the marks are: the tool
     only re-renders when the selection deep-differs, so a flag read outside it keeps the value
     of the first render — in Markdown the editor mounts uneditable until its converter has
     arrived, and every tool stayed disabled after it. */
  editable: boolean;
  canUndo: boolean;
  canRedo: boolean;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  through: boolean;
  header2: boolean;
  header3: boolean;
  bulletedList: boolean;
  numberedList: boolean;
  justifyLeft: boolean;
  justifyCenter: boolean;
  justifyRight: boolean;
  blockquote: boolean;
  codeBlock: boolean;
}

/** One toolbar tool, subscribing to the editor's state rather than re-rendering the shell. */
function ToolControls({
  editor,
  toolKey,
  onCommand,
}: {
  editor: Editor | null;
  toolKey: string;
  onCommand: (key: string, anchor: HTMLElement) => void;
}) {
  const state = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      if (!current) return null;
      return {
        editable: current.isEditable,
        canUndo: current.can().undo(),
        canRedo: current.can().redo(),
        bold: current.isActive('bold'),
        italic: current.isActive('italic'),
        underline: current.isActive('underline'),
        through: current.isActive('strike'),
        header2: current.isActive('heading', { level: 2 }),
        header3: current.isActive('heading', { level: 3 }),
        bulletedList: current.isActive('bulletList'),
        numberedList: current.isActive('orderedList'),
        /* Left is the alignment's own default: it reads as pressed whenever the other two do not. */
        justifyLeft: !current.isActive({ textAlign: 'center' }) && !current.isActive({ textAlign: 'right' }),
        justifyCenter: current.isActive({ textAlign: 'center' }),
        justifyRight: current.isActive({ textAlign: 'right' }),
        blockquote: current.isActive('blockquote'),
        codeBlock: current.isActive('codeBlock'),
      } satisfies ToolState;
    },
  });
  if (!editor) return null;
  const active = state?.[toolKey as keyof ToolState] === true;
  const disabled = !state?.editable || (toolKey === 'undo' && !state.canUndo) || (toolKey === 'redo' && !state.canRedo);
  return (
    <ToolButton
      toolKey={toolKey}
      active={active}
      disabled={disabled}
      onActivate={(anchor) => onCommand(toolKey, anchor)}
    />
  );
}

export default function RichTextEditor({
  value = '',
  onChange,
  placeholder = '请输入内容…',
  disabled = false,
  enableImageUpload = true,
  getToken,
  label,
  size,
  invalid = false,
  describedBy,
  handleRef,
  onUploaded,
  onUploadingChange,
  format = 'bbcode',
}: RichTextEditorProps) {
  const markdown = format === 'markdown';
  const toolbar = TOOLBARS[format];
  /* The Markdown converter arrives in its own chunk, so the forum's editor never carries it; the
     text is not editable, and its value not read, until it has. */
  const [converter, setConverter] = useState<MarkdownConverter | null>(null);
  const ready = !markdown || converter !== null;
  useEffect(() => {
    if (!markdown) return;
    let alive = true;
    void import('@/lib/markdown').then((module) => {
      if (alive) setConverter(module);
    });
    return () => {
      alive = false;
    };
  }, [markdown]);
  /* An upload is the uploader's alone until a post, a comment, a profile — or, since the backend
     took them as media targets, an announcement, a notice or a tag's description — references it.
     All four formats bound here publish the picture and keep it out of the expiry sweep, so the
     Markdown fields upload too; before that they could not. */
  const canUpload = enableImageUpload;
  const toolbarId = useId();
  const panelsRef = useRef<RichTextEditorPanelsHandle | null>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  /* `handlePaste`/`handleDrop`/`handleKeyDown` are built with the editor, and the editor is not
     available while its own options are: refs break the knot. */
  const editorRef = useRef<Editor | null>(null);
  const shortcutRef = useRef<(() => boolean) | null>(null);
  const isUpdatingRef = useRef(false);
  /* The value `writeValue` last put in the document, or null once the writer has changed it.
     A preview that arrives after an upload redraws only while this still matches: comparing
     the re-serialised document against the value never matched in Markdown, because
     `docToMarkdown` normalises what it is given (a run of blank lines, an escape), so a
     picture whose preview arrived late stayed on the path `<img>` cannot read. */
  const writtenRef = useRef<string | null>(null);
  const uploadsRef = useRef(new Set<AbortController>());
  const uploadingRef = useRef(0);
  const pendingFocusRef = useRef(false);
  const [overflow, setOverflow] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const expandedRef = useRef(expanded);
  const [plan, setPlan] = useState<ToolbarPlan>({ keys: toolbar.keys, overflow: false });
  const latest = useRef({
    value,
    onChange,
    placeholder,
    label,
    disabled,
    enableImageUpload: canUpload,
    getToken,
    invalid,
    describedBy,
    onUploaded,
    onUploadingChange,
    converter,
  });

  useLayoutEffect(() => {
    latest.current = {
      value,
      onChange,
      placeholder,
      label,
      disabled,
      enableImageUpload: canUpload,
      getToken,
      invalid,
      describedBy,
      onUploaded,
      onUploadingChange,
      converter,
    };
    expandedRef.current = expanded;
  });

  const reportUploading = useCallback((delta: number) => {
    const before = uploadingRef.current > 0;
    uploadingRef.current = Math.max(0, uploadingRef.current + delta);
    if (before !== uploadingRef.current > 0) latest.current.onUploadingChange?.(uploadingRef.current > 0);
  }, []);

  /** Uploads a picture and inserts its token preview, reporting the wait to the writer. */
  const uploadFile = useCallback(
    async (editor: Editor, file: File) => {
      if (!latest.current.enableImageUpload || latest.current.disabled) return;
      const readCredential = latest.current.getToken ?? readToken;
      const token = readCredential();
      if (!token) {
        showToast('登录后才能上传图片', 'error');
        return;
      }
      const controller = new AbortController();
      uploadsRef.current.add(controller);
      reportUploading(1);
      const outcome = await uploadForumPicture(token, file, { signal: controller.signal });
      uploadsRef.current.delete(controller);
      reportUploading(-1);
      if (controller.signal.aborted || editor.isDestroyed || readCredential() !== token || latest.current.disabled) {
        return;
      }
      if (!outcome.ok) {
        if (!outcome.aborted) showToast(outcome.message, 'error');
        return;
      }
      const preview = (await mediaPreview(token, outcome.path)) ?? rememberMediaPreview(outcome.path, file);
      if (editor.isDestroyed || latest.current.disabled) return;
      editor
        .chain()
        .focus()
        .setImage({ src: preview ?? getAssetUrl(outcome.path), alt: '' })
        .run();
      latest.current.onUploaded?.(outcome.path);
    },
    [reportUploading],
  );

  const editor = useEditor({
    immediatelyRender: false,
    editable: !disabled && ready,
    extensions: (markdown ? markdownExtensions : richTextExtensions)(() => placeholder),
    editorProps: {
      attributes: {
        class: 'rich-text-content focus-visible:outline-hidden',
        role: 'textbox',
        'aria-multiline': 'true',
        spellcheck: 'true',
      },
      // Context menus leave focus in the editor. Skip ProseMirror’s Escape handling
      // without preventing the key: the active overlay must receive it instead.
      handleDOMEvents: {
        keydown: (_view, event) => event.key === 'Escape' && shellRef.current?.hasAttribute('data-panel-open'),
      },
      // A quick second click after Escape is a double click to ProseMirror. Its default
      // word selection would put the caret beside the image and lose the action target.
      handleDoubleClickOn: (view, _pos, node, nodePos) => {
        if (node.type.name !== 'image') return false;
        view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, nodePos)));
        return true;
      },
      handleKeyDown: (_view, event) => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k')
          return shortcutRef.current?.() ?? false;
        return false;
      },
      handlePaste: (_view, event) => {
        const file = Array.from(event.clipboardData?.files ?? []).find((item) => item.type.startsWith('image/'));
        if (!file || !editorRef.current || !latest.current.enableImageUpload) return false;
        event.preventDefault();
        void uploadFile(editorRef.current, file);
        return true;
      },
      handleDrop: (view, event, _slice, moved) => {
        if (moved) return false;
        const file = Array.from(event.dataTransfer?.files ?? []).find((item) => item.type.startsWith('image/'));
        if (!file || !editorRef.current || !latest.current.enableImageUpload) return false;
        event.preventDefault();
        /* The drop point becomes the insertion point, as a dragged picture's would. */
        const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
        if (at) editorRef.current.commands.setTextSelection(at.pos);
        void uploadFile(editorRef.current, file);
        return true;
      },
    },
    onUpdate: ({ editor: current }) => {
      if (isUpdatingRef.current) return;
      /* Whatever was written is no longer what the document holds. */
      writtenRef.current = null;
      latest.current.onChange(editorValue(current, latest.current.converter));
    },
  });

  useEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  useImperativeHandle(
    handleRef,
    () => ({
      focus() {
        if (editorRef.current) editorRef.current.chain().focus('end').run();
        else pendingFocusRef.current = true;
      },
    }),
    [],
  );

  /** Replaces the document with `next`, then reads the pictures it names that have no preview. */
  const writeValue = useCallback(
    (current: Editor, next: string) => {
      const redraw = () => {
        isUpdatingRef.current = true;
        try {
          current.commands.setContent(
            converter ? converter.markdownToHtml(previewMediaText(next)) : previewMediaText(bbcodeToHtml(next)),
            {
              emitUpdate: false,
            },
          );
        } finally {
          isUpdatingRef.current = false;
          writtenRef.current = next;
        }
      };
      const focused = current.isFocused;
      redraw();
      if (focused) queueMicrotask(() => current.commands.focus());
      const token = (latest.current.getToken ?? readToken)();
      const missing = token ? mediaWithoutPreview(next) : [];
      if (!token || missing.length === 0) return;
      void Promise.all(missing.map((path) => mediaPreview(token, path))).then((previews) => {
        if (!previews.some(Boolean) || current.isDestroyed || current.isFocused) return;
        if (writtenRef.current === next) redraw();
      });
    },
    [converter],
  );

  /* Controlled resets (a draft restored, a post opened for editing) land here; ordinary typing
     already carries the same value back, so this compares before it writes. */
  useEffect(() => {
    if (!editor || isUpdatingRef.current || !ready) return;
    if (editorValue(editor, converter) !== value) writeValue(editor, value);
  }, [editor, value, writeValue, converter, ready]);

  /* The contextual panel follows the selection, the way the field's own actions do: into a
     link, onto a picture, into a table. It is not opened while the writer cannot edit. */
  useEffect(() => {
    if (!editor) return;
    const sync = () => {
      const panels = panelsRef.current;
      if (!panels || !editor.isEditable) return;
      syncEditorContext(editor, panels);
    };
    sync();
    editor.on('selectionUpdate', sync);
    /* The DOM's `focusout` rather than the editor's `blur`: it says where focus went. To one of
       the editor's floating panels — a row of a menu — and the sync must not answer: it would
       re-hang the open 链接操作 off the link in the text while the pointer is on a row of the
       one hanging off the toolbar button, the rows would remount under the click, and 修改链接
       never opened. The panel keeps the menu itself; its outside press closes it. */
    const onFocusOut = (event: FocusEvent) => {
      if (event.relatedTarget instanceof Node && !shellRef.current?.contains(event.relatedTarget)) return;
      sync();
    };
    // Clicking the current cell (notably the first cell after inserting a table) or
    // a selected image reopens its actions without a Tiptap selectionUpdate.
    const onClick = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest('td, th, img, a')) sync();
    };
    const editable = editor.view.dom;
    editable.addEventListener('click', onClick);
    editable.addEventListener('focusout', onFocusOut);
    return () => {
      editor.off('selectionUpdate', sync);
      editable.removeEventListener('click', onClick);
      editable.removeEventListener('focusout', onFocusOut);
    };
  }, [editor]);

  /* The editable's name, validity and description follow their props. */
  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    dom.setAttribute('aria-label', label || placeholder);
    if (invalid) dom.setAttribute('aria-invalid', 'true');
    else dom.removeAttribute('aria-invalid');
    if (describedBy) dom.setAttribute('aria-describedby', describedBy);
    else dom.removeAttribute('aria-describedby');
    if (disabled) dom.setAttribute('aria-disabled', 'true');
    else dom.removeAttribute('aria-disabled');
    dom.classList.toggle('disabled-content', disabled);
  }, [editor, label, placeholder, invalid, describedBy, disabled]);

  useEffect(() => {
    if (!editor) return;
    /* `emitUpdate: false`: this call only carries the field's editable state. Tiptap emits an
       `update` for it by default, and the Markdown format is where that did damage — its
       `ready` flips only once the converter has arrived, so this ran with the document still
       empty, reported that empty value to `onChange`, and the parent wrote it back over the
       description it had just handed down. The editor then had nothing to load, because the
       value it was comparing against was the one it had wiped. */
    editor.setEditable(!disabled && ready, false);
    if (disabled) panelsRef.current?.close();
    if (pendingFocusRef.current && !disabled && ready) {
      pendingFocusRef.current = false;
      editor.chain().focus('end').run();
    }
  }, [editor, disabled, ready]);

  useEffect(
    () => () => {
      for (const controller of uploadsRef.current) controller.abort();
      uploadsRef.current.clear();
      if (uploadingRef.current > 0) {
        uploadingRef.current = 0;
        latest.current.onUploadingChange?.(false);
      }
    },
    [],
  );

  /* The row's plan follows its width; nothing re-renders unless the tools that fit changed. */
  useEffect(() => {
    const row = rowRef.current;
    const shell = shellRef.current;
    if (!row || !shell) return;
    const apply = () => {
      const next = planToolbar(toolbar.keys, toolbar.priority, row.clientWidth, toolSize(shell), expandedRef.current);
      setPlan((previous) =>
        previous.overflow === next.overflow && previous.keys.join() === next.keys.join() ? previous : next,
      );
      setOverflow(next.overflow);
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(shell);
    return () => observer.disconnect();
  }, [toolbar]);

  const openPanel = useCallback(
    (key: string, anchor: HTMLElement) => {
      const current = editorRef.current;
      const panels = panelsRef.current;
      if (!current || !panels || !current.isEditable) return;
      openEditorPanel(
        current,
        panels,
        key,
        anchor,
        () => fileInputRef.current?.click(),
        !latest.current.enableImageUpload,
      );
    },
    // A module-level command surface: the editor and the panels arrive through refs.
    [],
  );

  /* ⌘K opens the link panel at the toolbar's own link tool, so its popover shares the
     pointer flow's anchor. */
  useEffect(() => {
    shortcutRef.current = () => {
      const anchor = shellRef.current?.querySelector<HTMLElement>('[data-toolbar-tool="insertLink"]');
      if (!anchor || !editorRef.current?.isEditable) return false;
      openPanel('insertLink', anchor);
      return true;
    };
  }, [openPanel]);

  const runCommand = useCallback(
    (key: string, anchor: HTMLElement) => {
      const current = editorRef.current;
      if (!current || !current.isEditable) return;
      if (PANEL_TOOLS.has(key)) {
        openPanel(key, anchor);
        return;
      }
      const chain = current.chain().focus();
      if (key === 'bold') chain.toggleBold().run();
      else if (key === 'italic') chain.toggleItalic().run();
      else if (key === 'underline') chain.toggleUnderline().run();
      else if (key === 'through') chain.toggleStrike().run();
      else if (key === 'clearStyle') chain.unsetAllMarks().clearNodes().run();
      else if (key === 'header2') chain.toggleHeading({ level: 2 }).run();
      else if (key === 'header3') chain.toggleHeading({ level: 3 }).run();
      else if (key === 'bulletedList') chain.toggleBulletList().run();
      else if (key === 'numberedList') chain.toggleOrderedList().run();
      else if (key === 'justifyLeft') chain.setTextAlign('left').run();
      else if (key === 'justifyCenter') chain.setTextAlign('center').run();
      else if (key === 'justifyRight') chain.setTextAlign('right').run();
      else if (key === 'blockquote') chain.toggleBlockquote().run();
      else if (key === 'codeBlock') chain.toggleCodeBlock().run();
      else if (key === 'undo') chain.undo().run();
      else if (key === 'redo') chain.redo().run();
    },
    [openPanel],
  );

  const toggleExpanded = () => {
    const next = !expanded;
    setExpanded(next);
    expandedRef.current = next;
    const row = rowRef.current;
    const shell = shellRef.current;
    if (row && shell) {
      const planned = planToolbar(toolbar.keys, toolbar.priority, row.clientWidth, toolSize(shell), next);
      setPlan(planned);
      setOverflow(planned.overflow);
    }
  };

  const [phone, wide] = EDITOR_MIN_HEIGHT[size ?? 'default'];

  return (
    <div
      ref={shellRef}
      data-invalid={invalid ? '' : undefined}
      data-disabled={disabled ? '' : undefined}
      className={EDITOR_FRAME_CLASS_NAME}
      style={
        {
          '--editor-min-phone': `${phone}px`,
          '--editor-min-wide': `${wide}px`,
          '--editor-icon-size': `${ICON.control}px`,
        } as CSSProperties
      }
    >
      <FollowHeight track>
        <div
          ref={rowRef}
          data-toolbar-row=""
          data-expanded={expanded ? '' : undefined}
          className={EDITOR_TOOLBAR_CLASS_NAME}
          /* Keep the editing selection on pointer presses, including 更多格式. Keyboard users
             can still tab to each button and operate it normally. */
          onPointerDown={(event) => {
            if (event.button === 0) event.preventDefault();
          }}
        >
          <div id={toolbarId} role="toolbar" aria-label="格式" className="rich-text-toolbar min-w-0 flex-1">
            {plan.keys.map((key, index) =>
              key === '|' ? (
                <span key={`divider-${index}`} data-toolbar-divider="" aria-hidden="true" />
              ) : (
                <ToolControls key={key} editor={editor} toolKey={key} onCommand={runCommand} />
              ),
            )}
          </div>
          {overflow && (
            <button
              type="button"
              data-toolbar-toggle=""
              data-ripple=""
              className={TOOL_FEEDBACK}
              aria-label="更多格式"
              aria-expanded={expanded}
              aria-controls={toolbarId}
              disabled={disabled}
              onClick={toggleExpanded}
            >
              {/* Three dots, or a chevron to fold the extra rows away. */}
              <svg viewBox="0 0 24 24" aria-hidden="true">
                {expanded ? (
                  <path d="M7.41 15.41 12 10.83l4.59 4.58L18 14l-6-6-6 6z" />
                ) : (
                  <path d="M6 10c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm12 0c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm-6 0c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z" />
                )}
              </svg>
            </button>
          )}
        </div>
      </FollowHeight>
      <div data-editor-host="">
        <EditorContent editor={editor} />
      </div>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          const current = editorRef.current;
          if (file && current) void uploadFile(current, file);
        }}
      />
      <RichTextEditorPanels handleRef={panelsRef} ownerRef={shellRef} />
    </div>
  );
}

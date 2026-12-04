'use client';

import {
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
  type RefObject,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { MdClose, MdFormatColorReset, MdImage, MdUpload } from 'react-icons/md';
import Button from '@/components/Button';
import IconButton from '@/components/IconButton';
import { Input } from '@/components/Input';
import Menu, { type MenuAction } from '@/components/Menu';
import Modal from '@/components/Modal';
import Popover, { type PopoverHandle } from '@/components/Popover';
import { safeUrl } from '@/lib/bbcode';
import { ICON } from '@/lib/icons';
import { cn } from '@/lib/utils';

/** The insertion grid answers the toolbar's former row/column form: 10 is its old maximum. */
const TABLE_PICKER_SIZE = 10;

interface PanelBase {
  key: string;
  title: string;
  anchor: HTMLElement;
}

export interface EditorColorPanel extends PanelBase {
  kind: 'color';
  colors: string[];
  value: string;
  pick: (color: string | null) => void;
}

export interface EditorImageMenu extends PanelBase {
  kind: 'image';
  uploadDisabled: boolean;
  select: (key: 'uploadImage' | 'insertImage') => void;
}

export interface EditorFormField {
  label: string;
  value: string;
  required?: boolean;
  url?: boolean;
  max?: number;
}

export interface EditorFormPanel extends PanelBase {
  kind: 'form';
  fields: EditorFormField[];
  submit: (values: string[]) => void;
  returnFocus: () => HTMLElement | null;
  restore?: () => void;
  /** Hangs off its anchor button like the colour and table panels, instead of opening as a
   *  dialog. */
  popover?: boolean;
}

export interface EditorContextMenu extends PanelBase {
  kind: 'context';
  items: MenuAction[];
  select: (key: string) => void;
  dismiss: () => void;
}

export interface EditorTableMenu extends PanelBase {
  kind: 'table';
  rows: number;
  cols: number;
  submit: (rows: number, cols: number) => void;
}

export type EditorPanelRequest = EditorColorPanel | EditorImageMenu | EditorFormPanel | EditorTableMenu;
type Entry<T> = { request: T; open: boolean; revision: number };
type PanelState = {
  color?: Entry<EditorColorPanel>;
  image?: Entry<EditorImageMenu>;
  form?: Entry<EditorFormPanel>;
  table?: Entry<EditorTableMenu>;
  context?: Entry<EditorContextMenu>;
};

export interface RichTextEditorPanelsHandle {
  open: (request: EditorPanelRequest) => void;
  context: (request: EditorContextMenu | null) => void;
  close: () => void;
}

function closeAll(state: PanelState): PanelState {
  return Object.fromEntries(Object.entries(state).map(([key, value]) => [key, { ...value, open: false }]));
}

function sameContext(a: EditorContextMenu, b: EditorContextMenu) {
  return (
    a.anchor === b.anchor &&
    a.items.length === b.items.length &&
    a.items.every((item, index) => item.value === b.items[index].value && item.disabled === b.items[index].disabled)
  );
}

function ImageMenu({ entry, close }: { entry: Entry<EditorImageMenu>; close: () => void }) {
  const { request, open } = entry;
  const anchorRef = useMemo(() => ({ current: request.anchor }), [request.anchor]);
  useEffect(() => {
    request.anchor.setAttribute('aria-haspopup', 'menu');
    request.anchor.setAttribute('aria-expanded', String(open));
    return () => request.anchor.setAttribute('aria-expanded', 'false');
  }, [request.anchor, open]);
  return (
    <Menu
      open={open}
      onClose={close}
      anchorRef={anchorRef}
      aria-label="插入图片"
      items={[
        {
          value: 'uploadImage',
          label: '上传图片',
          icon: <MdUpload size={ICON.standard} />,
          disabled: request.uploadDisabled,
        },
        { value: 'insertImage', label: '网络图片', icon: <MdImage size={ICON.standard} /> },
      ]}
      onSelect={(key) => request.select(key as 'uploadImage' | 'insertImage')}
    />
  );
}

/**
 * The insert-table control's dropdown: a grid whose hovered cell is the table's bottom-right
 * corner. Hover previews, a press-and-drag extends the selection, and release inserts; the arrow
 * keys do the same from the keyboard, with Enter inserting. It replaces the old row/column form.
 */
function TableMenu({ entry, close }: { entry: Entry<EditorTableMenu>; close: () => void }) {
  const { request, open } = entry;
  const anchorRef = useMemo(() => ({ current: request.anchor }), [request.anchor]);
  const gridRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const [cursor, setCursor] = useState({ row: request.rows - 1, col: request.cols - 1 });
  const rows = cursor.row + 1;
  const cols = cursor.col + 1;
  useEffect(() => {
    request.anchor.setAttribute('aria-haspopup', 'dialog');
    request.anchor.setAttribute('aria-expanded', String(open));
    return () => request.anchor.setAttribute('aria-expanded', 'false');
  }, [request.anchor, open]);
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => gridRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [open, request]);
  const aim = (row: number, col: number) => {
    setCursor({
      row: Math.max(0, Math.min(TABLE_PICKER_SIZE - 1, row)),
      col: Math.max(0, Math.min(TABLE_PICKER_SIZE - 1, col)),
    });
  };
  /* The pointer may leave the pressed cell, so the grid owns the gesture: the cell under the
     pointer is found from the viewport, not from the event target. */
  const aimAt = (event: ReactPointerEvent) => {
    const cell = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-table-cell]');
    if (!cell) return null;
    const row = Number(cell.dataset.row);
    const col = Number(cell.dataset.col);
    if (!Number.isInteger(row) || !Number.isInteger(col)) return null;
    aim(row, col);
    return { row, col };
  };
  const insert = (row: number, col: number) => {
    request.submit(row + 1, col + 1);
    close();
  };
  return (
    <Popover
      open={open}
      anchorRef={anchorRef}
      matchAnchorWidth={false}
      inset={false}
      role="dialog"
      aria-label={request.title}
      className="w-64"
      estimatedHeight={272}
      onClose={(refocus) => {
        if (refocus) request.anchor.focus({ preventScroll: true });
        close();
      }}
    >
      <div className="flex flex-col gap-2 p-2">
        <div
          ref={gridRef}
          role="group"
          tabIndex={0}
          aria-label="选择表格大小，方向键调整，回车插入"
          className="grid touch-none select-none grid-cols-10 gap-0.5 rounded-sm p-1 focus-visible:ring-2 focus-ring focus-visible:outline-hidden"
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            dragging.current = true;
            aimAt(event);
          }}
          onPointerMove={(event) => {
            aimAt(event);
          }}
          onPointerUp={(event) => {
            if (!dragging.current) return;
            dragging.current = false;
            const cell = aimAt(event);
            insert(cell?.row ?? cursor.row, cell?.col ?? cursor.col);
          }}
          onPointerCancel={() => {
            dragging.current = false;
          }}
          onKeyDown={(event: ReactKeyboardEvent) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              insert(cursor.row, cursor.col);
              return;
            }
            const offsets: Record<string, [number, number]> = {
              ArrowLeft: [0, -1],
              ArrowRight: [0, 1],
              ArrowUp: [-1, 0],
              ArrowDown: [1, 0],
            };
            const offset = offsets[event.key];
            if (!offset) return;
            event.preventDefault();
            aim(cursor.row + offset[0], cursor.col + offset[1]);
          }}
        >
          {Array.from({ length: TABLE_PICKER_SIZE * TABLE_PICKER_SIZE }, (_, index) => {
            const row = Math.floor(index / TABLE_PICKER_SIZE);
            const col = index % TABLE_PICKER_SIZE;
            return (
              <span
                key={index}
                data-table-cell=""
                data-row={row}
                data-col={col}
                aria-hidden="true"
                className={cn(
                  'size-5 rounded-xs border',
                  row <= cursor.row && col <= cursor.col
                    ? 'border-primary bg-primary'
                    : 'border-outline-variant bg-surface-container-low',
                )}
              />
            );
          })}
        </div>
        <p className="px-1 text-label-m text-on-surface-variant" aria-live="polite">
          拖动或点击选择 · {rows} 行 × {cols} 列
        </p>
      </div>
    </Popover>
  );
}

function colorLabel(value: string) {
  const rgb = /^rgb\(\s*(\d+),\s*(\d+),\s*(\d+)\s*\)$/.exec(value);
  return rgb
    ? `#${rgb
        .slice(1)
        .map((channel) => Number(channel).toString(16).padStart(2, '0'))
        .join('')
        .toUpperCase()}`
    : value;
}

function ColorPanel({ entry, close }: { entry: Entry<EditorColorPanel>; close: () => void }) {
  const { request, open } = entry;
  const controls = useRef<(HTMLButtonElement | null)[]>([]);
  const anchorRef = useMemo(() => ({ current: request.anchor }), [request.anchor]);
  const [cursor, setCursor] = useState(0);
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() =>
      controls.current[Math.max(0, request.colors.indexOf(request.value))]?.focus(),
    );
    return () => cancelAnimationFrame(frame);
  }, [open, request]);
  useEffect(() => {
    request.anchor.setAttribute('aria-haspopup', 'dialog');
    request.anchor.setAttribute('aria-expanded', String(open));
    return () => request.anchor.setAttribute('aria-expanded', 'false');
  }, [request.anchor, open]);
  const pick = (color: string | null) => {
    request.pick(color);
    close();
  };
  return (
    <Popover
      open={open}
      anchorRef={anchorRef}
      matchAnchorWidth={false}
      inset={false}
      role="dialog"
      aria-label={request.title}
      className="w-72"
      estimatedHeight={288}
      onClose={(refocus) => {
        if (refocus) request.anchor.focus({ preventScroll: true });
        close();
      }}
    >
      <div className="flex flex-col gap-2 p-2">
        <div className="flex items-center justify-between gap-2 px-2">
          <span className="text-title-s text-on-surface">{request.title}</span>
          <IconButton
            size="sm"
            dismiss
            aria-label="关闭"
            icon={<MdClose />}
            onClick={() => {
              request.anchor.focus();
              close();
            }}
          />
        </div>
        <Button variant="text" fullWidth icon={<MdFormatColorReset />} onClick={() => pick(null)}>
          {request.key === 'bgColor' ? '清除背景颜色' : '默认文字颜色'}
        </Button>
        <div className="grid grid-cols-5 gap-1" role="group" aria-label={request.title}>
          {request.colors.map((color, index) => (
            <IconButton
              key={color}
              ref={(node) => {
                controls.current[index] = node;
              }}
              aria-label={`选择颜色 ${colorLabel(color)}`}
              toggle
              selected={color === request.value}
              tabIndex={index === cursor ? 0 : -1}
              shape="square"
              className="touch-size justify-self-center"
              onFocus={() => setCursor(index)}
              onClick={() => pick(color)}
              icon={
                <span
                  className="forced-boundary block size-6 rounded-xs border border-outline-variant"
                  style={{ backgroundColor: color }}
                />
              }
              onKeyDown={(event) => {
                const offsets: Record<string, number> = {
                  ArrowLeft: -1,
                  ArrowRight: 1,
                  ArrowUp: -5,
                  ArrowDown: 5,
                };
                let next = index;
                if (event.key in offsets)
                  next = Math.max(0, Math.min(request.colors.length - 1, index + offsets[event.key]));
                else if (event.key === 'Home') next = 0;
                else if (event.key === 'End') next = request.colors.length - 1;
                else return;
                event.preventDefault();
                controls.current[next]?.focus();
              }}
            />
          ))}
        </div>
      </div>
    </Popover>
  );
}

function FormPanel({ entry, close }: { entry: Entry<EditorFormPanel>; close: () => void }) {
  const { request, open, revision } = entry;
  const popover = request.popover === true;
  const anchorRef = useMemo(() => ({ current: request.anchor }), [request.anchor]);
  const formId = useId();
  const [draft, setDraft] = useState({
    revision,
    values: request.fields.map((field) => field.value),
    errors: {} as Record<number, string>,
  });
  if (draft.revision !== revision)
    setDraft({ revision, values: request.fields.map((field) => field.value), errors: {} });
  const pending = useRef<{ revision: number; values: string[] } | null>(null);
  const fields = useRef<(HTMLInputElement | null)[]>([]);
  useEffect(() => {
    if (!request.anchor.matches('button')) return;
    request.anchor.setAttribute('aria-expanded', String(open));
    return () => request.anchor.setAttribute('aria-expanded', 'false');
  }, [request.anchor, open]);
  /* A popover moves no focus of its own; the first field takes it, as it does in the dialog. */
  useEffect(() => {
    if (!popover || !open) return;
    const frame = requestAnimationFrame(() => fields.current[0]?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [popover, open]);
  const cancel = () => {
    pending.current = null;
    close();
  };
  /* Leaving a popover: the button takes focus back when the dismissal is the keyboard's, and the
     editor's own caret returns through `restore` exactly as it does when the dialog has gone. */
  const dismiss = (refocus: boolean) => {
    if (refocus) request.anchor.focus({ preventScroll: true });
    request.restore?.();
    cancel();
  };
  const fieldsMarkup = request.fields.map((field, index) => (
    <Input
      key={index}
      ref={(node) => {
        fields.current[index] = node;
      }}
      data-autofocus={index === 0 ? '' : undefined}
      label={field.label}
      required={field.required}
      value={draft.values[index] ?? ''}
      inputMode={field.max ? 'numeric' : field.url ? 'url' : 'text'}
      type={field.max ? 'number' : 'text'}
      min={field.max ? 1 : undefined}
      max={field.max}
      placeholder={field.url ? 'https://…' : undefined}
      error={draft.errors[index]}
      onChange={(event) =>
        setDraft((current) => ({
          ...current,
          values: current.values.map((value, position) => (position === index ? event.target.value : value)),
          errors: { ...current.errors, [index]: '' },
        }))
      }
    />
  ));
  const accept = (values: string[]) => {
    /* The dialog applies the link once its exit has finished; nothing is left behind a popover
       to pull focus back, so its command runs at once. */
    if (popover) request.submit(values);
    else pending.current = { revision, values };
    close();
  };
  const onSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const values = draft.values.map((value) => value.trim());
    const errors: Record<number, string> = {};
    request.fields.forEach((field, index) => {
      const value = values[index];
      if (field.required && !value) errors[index] = `请输入${field.label}`;
      else if (field.url && value && !safeUrl(value)) errors[index] = '请输入有效的链接地址';
      else if (field.max && (!Number.isInteger(Number(value)) || Number(value) < 1 || Number(value) > field.max))
        errors[index] = `请输入 1 至 ${field.max} 的整数`;
    });
    setDraft((current) => ({ ...current, errors }));
    const first = Object.keys(errors)[0];
    if (first !== undefined) {
      fields.current[Number(first)]?.focus();
      return;
    }
    accept(values);
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLFormElement>) => {
    if (event.key === 'Enter') event.stopPropagation();
    if (event.key !== 'Tab' || !popover) return;
    /* A popover traps nothing, and the form is a question with a last answer: Tab at either
       end turns back into the panel rather than walking out into the page behind it. */
    const stops = event.currentTarget.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
    );
    const first = stops[0];
    const last = stops[stops.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !event.currentTarget.contains(active))) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first?.focus();
    }
  };

  if (popover) {
    const actions = (
      <div className="flex justify-end gap-2 pt-2">
        <Button variant="text" onClick={() => dismiss(true)}>
          取消
        </Button>
        <Button type="submit" variant="filled">
          {request.key === 'editLink' ? '保存' : '插入'}
        </Button>
      </div>
    );
    return (
      <Popover
        open={open}
        anchorRef={anchorRef}
        matchAnchorWidth={false}
        inset={false}
        role="dialog"
        aria-label={request.title}
        className="w-80"
        estimatedHeight={request.fields.length > 1 ? 244 : 160}
        onClose={dismiss}
      >
        <form id={formId} className="flex flex-col gap-3 p-2" noValidate onSubmit={onSubmit} onKeyDown={onKeyDown}>
          <div className="flex items-center justify-between gap-2 px-2">
            <span className="text-title-s text-on-surface">{request.title}</span>
            <IconButton size="sm" dismiss aria-label="关闭" icon={<MdClose />} onClick={() => dismiss(true)} />
          </div>
          {fieldsMarkup}
          {actions}
        </form>
      </Popover>
    );
  }
  return (
    <Modal
      isOpen={open}
      title={request.title}
      maxWidth="sm"
      onClose={cancel}
      returnFocus={request.returnFocus}
      onExited={() => {
        const action = pending.current;
        pending.current = null;
        if (action?.revision === revision) request.submit(action.values);
        else request.restore?.();
      }}
      footer={
        <>
          <Button variant="text" onClick={cancel}>
            取消
          </Button>
          <Button type="submit" form={formId} variant="filled">
            {request.key === 'editLink' ? '保存' : '插入'}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-4"
        noValidate
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.stopPropagation();
        }}
        onSubmit={onSubmit}
      >
        {fieldsMarkup}
      </form>
    </Modal>
  );
}

/** The editor uses the same overlay components as the rest of the app. Only command data is adapted. */
export default function RichTextEditorPanels({
  handleRef,
  ownerRef,
}: {
  handleRef: Ref<RichTextEditorPanelsHandle>;
  ownerRef: RefObject<HTMLElement | null>;
}) {
  const [state, setState] = useState<PanelState>({});
  const revision = useRef(0);
  const contextRef = useRef<PopoverHandle | null>(null);
  const contextAnchor = useMemo(
    () => ({ current: state.context?.request.anchor ?? null }),
    [state.context?.request.anchor],
  );
  const panelOpen = Boolean(
    state.image?.open || state.color?.open || state.form?.open || state.table?.open || state.context?.open,
  );
  useLayoutEffect(() => {
    const owner = ownerRef.current;
    owner?.toggleAttribute('data-panel-open', panelOpen);
    return () => owner?.removeAttribute('data-panel-open');
  }, [ownerRef, panelOpen]);
  useImperativeHandle(
    handleRef,
    () => ({
      open(request) {
        const next = ++revision.current;
        setState((current) => {
          if (request.kind === 'color' && current.color?.open && current.color.request.anchor === request.anchor) {
            return { ...current, color: { ...current.color, open: false } };
          }
          if (request.kind === 'image' && current.image?.open && current.image.request.anchor === request.anchor) {
            return { ...current, image: { ...current.image, open: false } };
          }
          if (request.kind === 'table' && current.table?.open && current.table.request.anchor === request.anchor) {
            return { ...current, table: { ...current.table, open: false } };
          }
          return { ...closeAll(current), [request.kind]: { request, open: true, revision: next } };
        });
      },
      context(request) {
        setState((current) => {
          if (!request || current.color?.open || current.image?.open || current.form?.open || current.table?.open) {
            if (
              !request &&
              !current.color?.open &&
              !current.image?.open &&
              !current.form?.open &&
              !current.table?.open &&
              contextRef.current?.element?.contains(document.activeElement)
            )
              return current;
            return current.context?.open ? { ...current, context: { ...current.context, open: false } } : current;
          }
          if (current.context?.open && sameContext(current.context.request, request)) return current;
          return { ...current, context: { request, open: true, revision: 0 } };
        });
      },
      close() {
        setState((current) => closeAll(current));
      },
    }),
    [],
  );
  const close = (kind: keyof PanelState, expected: number) =>
    setState((current) => {
      const entry = current[kind];
      return entry?.revision === expected && entry.open ? { ...current, [kind]: { ...entry, open: false } } : current;
    });
  return (
    <>
      {state.image && <ImageMenu entry={state.image} close={() => close('image', state.image!.revision)} />}
      {state.color && <ColorPanel entry={state.color} close={() => close('color', state.color!.revision)} />}
      {state.form && <FormPanel entry={state.form} close={() => close('form', state.form!.revision)} />}
      {state.table && (
        <TableMenu key={state.table.revision} entry={state.table} close={() => close('table', state.table!.revision)} />
      )}
      {state.context && (
        <Menu
          open={state.context.open}
          aria-label={state.context.request.title}
          handleRef={contextRef}
          anchorRef={contextAnchor}
          items={state.context.request.items}
          focusOnOpen={false}
          onSelect={state.context.request.select}
          onClose={() => {
            state.context!.request.dismiss();
            close('context', 0);
          }}
        />
      )}
    </>
  );
}

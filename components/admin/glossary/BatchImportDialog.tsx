'use client';

import { useRef, useState } from 'react';
import Button from '@/components/Button';
import Card from '@/components/Card';
import DropZone from '@/components/DropZone';
import { Textarea } from '@/components/Input';
import Modal from '@/components/Modal';
import { AdminForm, AdminNote } from '../AdminForm';
import { parseImport, parseJsonImport, type ImportTask } from './model';

const FORM_ID = 'glossary-import-form';
type Outcome = Awaited<ReturnType<typeof import('@/lib/api/admin').batchImportDictionaryTags>>;
export default function BatchImportDialog({
  open,
  importing,
  onClose,
  onImport,
  outcome,
  canImportSensitive,
  onOutcomeClear,
}: {
  open: boolean;
  importing: boolean;
  onClose: () => void;
  onImport: (tasks: ImportTask[]) => void;
  outcome: Outcome | null;
  canImportSensitive: boolean;
  onOutcomeClear: () => void;
}) {
  const [text, setText] = useState('');
  const [format, setFormat] = useState<'text' | 'json'>('text');
  const [fileName, setFileName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const ticket = useRef(0);
  const [reading, setReading] = useState(false);
  const replaceDraft = (value: string, message: string | null = null) => {
    ++ticket.current;
    setReading(false);
    setText(value);
    setFileName('');
    setError(message);
    onOutcomeClear();
  };
  const close = () => {
    if (importing) return;
    ++ticket.current;
    onClose();
  };
  const switchFormat = (next: typeof format) => {
    if (format === next && !reading) return;
    replaceDraft(text);
    setFormat(next);
  };
  const readFile = async (file: File) => {
    if (importing) return;
    if (!/\.(jsonl?|txt)$/i.test(file.name)) return replaceDraft('', '只支持 JSON、JSONL 或 TXT 文件');
    if (file.size > 900 * 1024) return replaceDraft('', '文件超过 900 KiB，请拆分后导入');
    replaceDraft('');
    const id = ticket.current;
    setReading(true);
    try {
      const bytes = await file.arrayBuffer();
      if (id !== ticket.current) return;
      const value = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (!value.trim()) return replaceDraft('', '文件为空，请重新选择');
      setText(value);
      setFileName(file.name);
      setFormat(file.name.toLowerCase().endsWith('.txt') ? 'text' : 'json');
    } catch {
      if (id === ticket.current) setError('文件读取失败，请选择 UTF-8 编码的文件');
    } finally {
      if (id === ticket.current) setReading(false);
    }
  };
  const oversized = new TextEncoder().encode(text).byteLength > 900 * 1024;
  const input = oversized ? '' : text;
  const parsed = format === 'text' ? { ...parseImport(input), invalid: [] } : parseJsonImport(input);
  const exceedsLimits = oversized || parsed.tasks.length > 10000;
  const needsAdmin = parsed.tasks.some((task) => task.sensitive === true) && !canImportSensitive;
  const blocked =
    importing || reading || exceedsLimits || needsAdmin || Boolean(outcome) || Boolean(error) || !parsed.tasks.length;
  const submit = () => {
    if (!blocked) onImport(parsed.tasks);
  };
  const helper = importing
    ? `正在逐条导入 ${parsed.tasks.length} 个标签…`
    : format === 'text'
      ? parsed.tasks.length
        ? `将新增 ${parsed.tasks.length} 个；已有词条将跳过`
        : '每行一个：英文标签 = 主译名，别名 1，别名 2'
      : parsed.tasks.length
        ? `可导入 ${parsed.tasks.length} 个；重复 ${parsed.skipped} 行将跳过，${parsed.invalid.length} 行无效`
        : '支持 JSON 数组、{tags:[…]}、{entries:[…]} 或逐行 JSON 对象';
  return (
    <Modal
      isOpen={open}
      onClose={close}
      closeOnEscape={!importing}
      title="导入标签"
      maxWidth="xl"
      footer={
        <>
          <Button variant="text" onClick={close} disabled={importing}>
            关闭
          </Button>
          <Button type="submit" form={FORM_ID} variant="filled" loading={importing} disabled={blocked}>
            导入 {parsed.tasks.length} 个
          </Button>
        </>
      }
    >
      <AdminForm id={FORM_ID} onSubmit={submit} className="max-w-none" aria-label="导入标签">
        {outcome && (
          <Card variant="filled" padding="sm" className="space-y-2">
            <p className="text-title-s">最近一次导入结果</p>
            <p className="text-body-m">{`新增 ${outcome.created}，已存在 ${outcome.skipped}，失败 ${outcome.failedIndices.length}`}</p>
            {outcome.remaining > 0 && (
              <AdminNote tone="warning">导入已停止，尚有 {outcome.remaining} 行未提交。</AdminNote>
            )}
            {outcome.uncertainIndices.length > 0 && (
              <AdminNote tone="warning">
                请求结果未确认的行：{outcome.uncertainIndices.join('、')}。请先检查词库，不要直接重试这些行。
              </AdminNote>
            )}
            {outcome.failedIndices.length > 0 && (
              <p className="text-body-s text-on-surface-variant wrap-anywhere">
                失败行：{outcome.failedIndices.join('、')}
              </p>
            )}
          </Card>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            variant={format === 'text' ? 'filled' : 'text'}
            disabled={importing}
            onClick={() => switchFormat('text')}
          >
            文本
          </Button>
          <Button
            variant={format === 'json' ? 'filled' : 'text'}
            disabled={importing}
            onClick={() => switchFormat('json')}
          >
            JSON / JSONL
          </Button>
        </div>
        {format === 'text' && (
          <AdminNote>
            TXT 只导入译名和别名。特殊字符使用转义行，请保留 #!picpony-v1 前缀。要保留简介、分类和标记，请使用 JSON。
          </AdminNote>
        )}
        <DropZone
          size="sm"
          surface="dialog"
          accept=".json,.jsonl,.txt,application/json,application/x-ndjson,text/plain"
          aria-label="选择词库导入文件"
          disabled={importing}
          onFile={readFile}
          onReject={() => replaceDraft('', '只支持 JSON、JSONL 或 TXT 文件')}
        >
          <p className="text-body-s wrap-anywhere">
            {reading ? '正在读取文件…' : fileName || '选择或拖入文件（最多 900 KiB）'}
          </p>
        </DropZone>
        <Textarea
          label={format === 'text' ? '要导入的标签' : 'JSON / JSONL 数据'}
          rows={9}
          className="resize-none font-mono"
          value={text}
          readOnly={importing}
          error={
            error ??
            (exceedsLimits
              ? '每次最多导入 10,000 行、900 KiB，请拆分后导入'
              : needsAdmin
                ? '只有管理员可以批量导入敏感标签'
                : undefined)
          }
          helper={helper}
          placeholder={
            format === 'text'
              ? 'twilight sparkle = 紫悦, 暮光闪闪, ts'
              : '支持 tags/entries 数组、JSON 数组或逐行 JSON 对象'
          }
          onChange={(event) => replaceDraft(event.target.value)}
        />
        {format === 'json' && parsed.invalid.length > 0 && (
          <AdminNote tone="warning">
            无效行：{parsed.invalid.slice(0, 30).join('、')}
            {parsed.invalid.length > 30 ? ' 等' : ''}。无效行不会提交。
          </AdminNote>
        )}
        {format === 'json' && (
          <AdminNote>只新增，不覆盖已有词条。修改已有译名请使用「工具 → 更新已有翻译」。未确认行请先查词库。</AdminNote>
        )}
      </AdminForm>
    </Modal>
  );
}

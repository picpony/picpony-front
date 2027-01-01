'use client';

import { useMemo, useRef, useState } from 'react';
import Badge from '@/components/Badge';
import Button from '@/components/Button';
import Checkbox from '@/components/Checkbox';
import { useConfirm } from '@/components/ConfirmDialog';
import DropZone from '@/components/DropZone';
import ErrorRetry from '@/components/ErrorRetry';
import { Textarea } from '@/components/Input';
import Modal from '@/components/Modal';
import { showToast } from '@/components/Toast';
import { AdminNote } from '@/components/admin/AdminForm';
import type { useAdminMutation } from '@/components/admin/useAdminMutation';
import * as admin from '@/lib/api/admin';
import { parseWikiText } from './wikiText';

const IMPORT_BYTE_LIMIT = admin.WIKI_IMPORT_LIMIT;

function previewWiki(mode: 'json' | 'text', input: string, fillOnly: boolean) {
  const encoder = new TextEncoder();
  if (encoder.encode(input).length > IMPORT_BYTE_LIMIT) return { error: '内容超过 900 KiB，请拆分后导入' };
  let json: unknown[] = [];
  let lines: string[] = [];
  const parsedText = parseWikiText(mode === 'text' ? input : '');
  if (mode === 'json' && input.trim()) {
    try {
      const value = JSON.parse(input);
      const rows = Array.isArray(value) ? value : value?.entries;
      if (!Array.isArray(rows)) return { error: '请提供数组，或包含 entries 数组的对象' };
      json = rows;
    } catch {
      return { error: 'JSON 格式无效，请检查括号和引号' };
    }
  } else if (mode === 'text') {
    if (parsedText.error) return { error: parsedText.error };
    lines = parsedText.lines;
  }
  const count = json.length || lines.filter((line) => line.trim()).length;
  if (count > 10000) return { error: '每次最多导入 10,000 条，请拆分后导入' };
  const body = admin.wikiImportBody(mode, mode === 'json' ? json : lines, fillOnly);
  const bytes = encoder.encode(JSON.stringify(body)).length;
  if (bytes > IMPORT_BYTE_LIMIT) return { error: '补齐字段并编码后请求超过 900 KiB，请拆分后导入' };
  const samples = mode === 'json' ? json.slice(0, 3).map((row) => admin.wikiImportRow(row)) : parsedText.samples;
  return { count, bytes, json, lines, samples };
}

export default function WikiImportDialog({
  token,
  open,
  mutation,
  onClose,
  onCommitted,
}: {
  token: string;
  open: boolean;
  mutation: ReturnType<typeof useAdminMutation>;
  onClose: () => void;
  onCommitted: () => void;
}) {
  const { confirmThen, confirmDialog } = useConfirm();
  const [fillOnly, setFillOnly] = useState(true);
  const [importMode, setImportMode] = useState<'json' | 'text'>('json');
  const [importText, setImportText] = useState('');
  const [importName, setImportName] = useState('');
  const [importError, setImportError] = useState('');
  const [reading, setReading] = useState(false);
  const fileTicket = useRef(0);
  const [report, setReport] = useState('');

  function resetImport() {
    ++fileTicket.current;
    setReading(false);
    setImportName('');
    setImportError('');
    setReport('');
    setImportText('');
  }
  function closeImport() {
    if (mutation.isPending('import')) return;
    ++fileTicket.current;
    onClose();
  }
  async function readFile(file: File) {
    resetImport();
    if (!/\.(txt|json)$/i.test(file.name)) {
      setImportError('只支持 JSON 或 TXT 文件');
      return;
    }
    if (!file.size || file.size > IMPORT_BYTE_LIMIT) {
      setImportError(file.size ? '文件超过 900 KiB，请拆分后导入' : '文件为空，请重新选择');
      return;
    }
    const ticket = fileTicket.current;
    setReading(true);
    try {
      const value = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      if (ticket !== fileTicket.current) return;
      setImportText(value);
      setImportName(file.name);
      setImportMode(file.name.toLowerCase().endsWith('.json') ? 'json' : 'text');
    } catch {
      if (ticket === fileTicket.current) setImportError('请确认文件为 UTF-8 编码后重新选择');
    } finally {
      if (ticket === fileTicket.current) setReading(false);
    }
  }
  const preview = useMemo(() => previewWiki(importMode, importText, fillOnly), [importMode, importText, fillOnly]);
  const importCount = preview.count ?? 0;
  const importBusy = mutation.busy || reading;
  const canImport = open && !importBusy && !importError && !!importCount;
  const startImport = () => {
    if (!canImport || !preview.count) return;
    const { json, lines } = preview;
    confirmThen(
      '确认导入百科',
      '将处理 ' +
        importCount +
        ' 条。已锁定词条会跳过。' +
        (importMode === 'json'
          ? fillOnly
            ? '只补空白字段，不覆盖已有内容。'
            : '未锁定的同名词条将按整条更新，缺失的文本字段会清空。'
          : fillOnly
            ? '仅补空白配音和简介。'
            : '同名词条将更新配音和简介，保留备用名和引用。'),
      () => {
        void mutation.run(
          () =>
            importMode === 'json'
              ? admin.importWikiEntries(token, json, fillOnly)
              : admin.importWikiText(token, lines, fillOnly),
          (result) => {
            const summary =
              '新增 ' +
              result.inserted +
              '，更新 ' +
              result.updated +
              '，跳过 ' +
              result.skipped +
              '，失败 ' +
              result.failed.length;
            if (!result.failed.length) {
              showToast('导入完成：' + summary, 'success');
              onClose();
              return;
            }
            setReport(
              summary +
                '。' +
                (importMode === 'json' ? '失败项序号' : '失败行号') +
                '：' +
                result.failed.slice(0, 20).join('、') +
                (result.failed.length > 20 ? '…' : '') +
                '。下方仅保留失败内容，请修正后再导入。',
            );
            setImportName('');
            setImportText(
              importMode === 'json'
                ? JSON.stringify(result.failed.map((n) => json[n - 1]))
                : result.failed.map((n) => lines[n - 1]).join('\n'),
            );
          },
          '百科导入失败',
          { key: 'import', onCommitted },
        );
      },
      { tone: 'filled', confirmLabel: '开始导入' },
    );
  };
  return (
    <>
      <Modal
        isOpen={open}
        onExited={resetImport}
        title="导入百科"
        maxWidth="xl"
        onClose={closeImport}
        closeOnOverlayClick={!mutation.busy}
        hideCloseButton={mutation.busy}
        closeOnEscape={!mutation.pendingKeys.has('import')}
        footer={
          <>
            <Button variant="text" onClick={closeImport} disabled={mutation.busy}>
              取消
            </Button>
            <Button
              variant="filled"
              onClick={startImport}
              loading={mutation.pendingKeys.has('import')}
              disabled={!canImport}
            >
              预览并导入（{importCount}）
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {(['json', 'text'] as const).map((mode) => (
              <Button
                key={mode}
                disabled={importBusy}
                variant={importMode === mode ? 'filled' : 'text'}
                aria-pressed={importMode === mode}
                onClick={() => {
                  setImportMode(mode);
                  setReport('');
                }}
              >
                {mode === 'json' ? 'JSON' : '文本'}
              </Button>
            ))}
          </div>
          <DropZone
            size="sm"
            surface="dialog"
            accept=".json,.txt,application/json,text/plain"
            aria-label="选择百科导入文件"
            onFile={readFile}
            onReject={readFile}
            disabled={mutation.busy}
          >
            <p className="text-body-m wrap-anywhere">
              {reading ? '读取中…' : importName || '选择或拖入 JSON / TXT 文件（最多 900 KiB）'}
            </p>
          </DropZone>
          {report && (
            <div role="status">
              <AdminNote tone="warning">{report}</AdminNote>
            </div>
          )}
          <Textarea
            readOnly={mutation.busy}
            label={importMode === 'json' ? 'JSON 数据' : '文本数据'}
            rows={7}
            value={importText}
            onChange={(event) => {
              ++fileTicket.current;
              setReading(false);
              setImportError('');
              setImportName('');
              setReport('');
              setImportText(event.target.value);
            }}
            placeholder={importMode === 'json' ? '粘贴数组或 {"entries": [...]}' : '英文名,原配,国语,"可换行的简介"'}
          />
          <Checkbox
            label="只补空白字段，保留已有资料"
            checked={fillOnly}
            disabled={importBusy}
            onChange={setFillOnly}
          />
          {!fillOnly && (
            <AdminNote tone="warning">覆盖模式会替换未锁定的同名词条。JSON 缺少的文本字段将被清空。</AdminNote>
          )}
          {importError && <ErrorRetry size="inline" title="文件无法读取" message={importError} />}
          {preview.error && <AdminNote tone="warning">{preview.error}</AdminNote>}
          {!!preview.count && (
            <section aria-label="导入预览" className="min-w-0 space-y-2 rounded-xl bg-surface-container-low p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-title-s">预览前 {preview.samples.length} 条</h3>
                <Badge>
                  {preview.count} 条 · {Math.ceil(preview.bytes / 1024)} KiB
                </Badge>
              </div>
              <ul className="divide-y divide-outline-variant">
                {preview.samples.map((row, i) => (
                  <li key={i} className="py-2 wrap-anywhere">
                    <p className="text-label-l">
                      {row === null
                        ? '词条格式无效'
                        : typeof row?.en === 'string' && row.en.trim() && row.en.trim() !== '0'
                          ? row.en.slice(0, 100)
                          : '英文名无效'}
                    </p>
                    <p className="text-body-s text-on-surface-variant">
                      {[row?.original_dub, row?.mandarin_dub]
                        .map((v) => (typeof v === 'string' && v.trim() ? v.slice(0, 80) : '—'))
                        .join(' / ')}
                    </p>
                    {typeof row?.description === 'string' && row.description.trim() && (
                      <p className="mt-1 whitespace-pre-wrap text-body-s wrap-anywhere">
                        {row.description.slice(0, 160)}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
          <AdminNote>
            每次最多 10,000 条，文件和编码后的请求均不超过 900 KiB。
            {importMode === 'json'
              ? '支持数组和含 entries 数组的对象。重复英文名以首次有效记录为准，库内重名跳过。'
              : '按英文名、原配、国语、简介分列。含逗号或换行的字段用英文双引号包裹，内部双引号写两次。'}
          </AdminNote>
        </div>
      </Modal>
      {confirmDialog}
    </>
  );
}

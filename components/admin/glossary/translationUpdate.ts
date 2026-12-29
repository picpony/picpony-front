import type { ImportMatch, ImportSnapshot } from '@/lib/api/admin';

export type TranslationInput = { line: number; en: string; cn?: string; aliases?: string[]; description?: string };
export type ReviewLine = {
  source: TranslationInput;
  before: ImportSnapshot | null;
  after: ImportSnapshot | null;
  status: 'missing' | 'ambiguous' | 'unchanged' | 'fill' | 'replace';
};
export const PAGE_SIZE = 20;
export const MAX_BYTES = 900 * 1024;

function readLine(value: unknown, line: number): TranslationInput | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  if (typeof item.en !== 'string') return null;
  const en = item.en.trim().toLowerCase();
  if (!en || Array.from(en).length > 300 || /[\u0000-\u001f\u007f-\u009f]/.test(en)) return null;
  const row: TranslationInput = { line, en };
  for (const key of ['cn', 'description'] as const) {
    const raw = item[key];
    if (raw === undefined) continue;
    if (typeof raw !== 'string' || raw.includes('\0')) return null;
    const text = raw.trim();
    if (Array.from(text).length > (key === 'cn' ? 1000 : 100000)) return null;
    if (text && !(key === 'cn' && text === '未翻译')) row[key] = text;
  }
  if (item.aliases !== undefined) {
    if (!Array.isArray(item.aliases) || item.aliases.length > 1000) return null;
    const names = new Map<string, string>();
    for (const raw of item.aliases) {
      if (typeof raw !== 'string') return null;
      const alias = raw.trim();
      if (!alias) continue;
      if (Array.from(alias).length > 300 || /[\u0000-\u001f\u007f-\u009f]/.test(alias)) return null;
      if (!names.has(alias.toLowerCase())) names.set(alias.toLowerCase(), alias);
    }
    if (names.size) row.aliases = [...names.values()];
  }
  return row.cn || row.description || row.aliases ? row : null;
}

export function parseUpdates(text: string) {
  const tasks: TranslationInput[] = [];
  const invalid: number[] = [];
  const duplicates: number[] = [];
  const result = { tasks, invalid, duplicates, error: '' };
  if (new TextEncoder().encode(text).length > MAX_BYTES) return { ...result, error: '文件超过 900 KiB，请拆分后再试' };
  if (!text.trim()) return result;
  const input: Array<[unknown, number]> = [];
  try {
    const data = JSON.parse(text);
    const rows = Array.isArray(data) ? data : (data?.tags ?? data?.entries);
    if (Array.isArray(rows)) rows.forEach((v, i) => input.push([v, i + 1]));
    else input.push([data, text.slice(0, text.search(/\S/)).split(/\r\n?|\n/).length]);
  } catch {
    text.split(/\r\n?|\n/).forEach((raw, i) => {
      const s = raw.trim();
      if (!s || s.startsWith('//') || s.startsWith('#')) return;
      try {
        input.push([JSON.parse(s), i + 1]);
      } catch {
        input.push([null, i + 1]);
      }
    });
  }
  if (input.length > 10000) return { ...result, error: '每次最多核对 10,000 条，请拆分后再试' };
  const seen = new Set<string>();
  for (const [v, line] of input) {
    const row = readLine(v, line);
    if (!row) {
      invalid.push(line);
      continue;
    }
    if (seen.has(row.en)) {
      duplicates.push(line);
      continue;
    }
    seen.add(row.en);
    tasks.push(row);
  }
  return result;
}

export function compareUpdate(source: TranslationInput, match: ImportMatch): ReviewLine {
  const before = match.tag;
  if (!before) return { source, before, after: null, status: match.matches ? 'ambiguous' : 'missing' };
  const after = {
    ...before,
    cn: source.cn ?? before.cn,
    aliases: source.aliases ?? before.aliases,
    description: source.description ?? before.description,
  };
  return { source, before, after, status: updateStatus(before, after) };
}

export function updateStatus(before: ImportSnapshot, after: ImportSnapshot): ReviewLine['status'] {
  const cnChanged = before.cn !== after.cn;
  const aliasesChanged = JSON.stringify(before.aliases) !== JSON.stringify(after.aliases);
  const descriptionChanged = before.description !== after.description;
  const changed = cnChanged || aliasesChanged || descriptionChanged;
  const protect =
    (cnChanged && !['', '未翻译'].includes(before.cn.trim())) ||
    (aliasesChanged && before.aliases.some((v) => v.trim())) ||
    (descriptionChanged && !!before.description.trim());
  return !changed ? 'unchanged' : protect ? 'replace' : 'fill';
}

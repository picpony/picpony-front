/**
 * The glossary editor's rules as plain functions — no React, no browser — held to the backend's
 * dictionary contract (`src/pg/dictionary.rs`):
 *
 * - **Untranslated is `cn === ''` or `cn === '未翻译'`**, and a save writes `未翻译` for "no
 *   translation" (the backend refuses an empty `cn`). The first translation is the main one, the rest are aliases.
 * - **A save writes the row whole** (`dictionary::Tag`): `restricted` is carried through, and an
 *   edit names the row's `revision` (`expected_revision`), so a save made on a stale row answers 409
 *   instead of overwriting someone else's edit. Absent flags are preserved by the server.
 * - **Batch import is create-only**: a tag the dictionary already holds answers 409 and is skipped.
 * - **Timestamps are RFC 3339 (`TIMESTAMPTZ`)**, parsed with `parseBackendTime`.
 */

import { formatDateTime, parseBackendTime } from '@/lib/format';

export interface GlossaryTag {
  duplicate_key?: string;
  duplicate_size?: number;
  id: number;
  en: string;
  cn: string;
  category: string;
  search_count: number;
  description: string;
  aliases: string[];
  restricted: boolean;
  original_translation?: boolean;
  sensitive?: boolean;
  revision: number;
}

export interface DerpiTagRow {
  name: string;
  category: string;
  images: number;
}

export interface TagForm {
  en: string;
  translations: string;
  category: string;
  search_count: number;
  description: string;
  /** Missing properties must not reset flags from an older representation. */
  flags?: TagFlags;
}

export interface TagFlags {
  restricted: boolean;
  original_translation?: boolean;
  sensitive?: boolean;
}

export const TAG_CATEGORIES: { value: string; label: string }[] = [
  { value: 'general', label: '常规（general）' },
  { value: 'oc', label: '原创角色（OC）' },
  { value: 'artist', label: '画师（artist）' },
  { value: 'spoiler', label: '剧透（spoiler）' },
  { value: 'character', label: '角色（character）' },
  { value: 'species', label: '种族（species）' },
  { value: 'rating', label: '分级（rating）' },
  { value: 'origin', label: '来源（origin）' },
  { value: 'content-official', label: '官方内容（content-official）' },
  { value: 'content-fanmade', label: '同人内容（content-fanmade）' },
  { value: 'error', label: '错误（error）' },
];

export const CATEGORY_FILTERS: { value: string; label: string }[] = [
  { value: 'all', label: '全部分类' },
  { value: 'general', label: '常规' },
  { value: 'oc', label: '原创角色' },
  { value: 'artist', label: '画师' },
  { value: 'spoiler', label: '剧透' },
  { value: 'character', label: '角色' },
  { value: 'species', label: '种族' },
  { value: 'rating', label: '分级' },
  { value: 'origin', label: '来源' },
  { value: 'content-official', label: '官方内容' },
  { value: 'content-fanmade', label: '同人内容' },
  { value: 'error', label: '错误' },
];

export const SORTS: { value: string; label: string }[] = [
  { value: 'count_desc', label: '热度从高到低' },
  { value: 'count_asc', label: '热度从低到高' },
  { value: 'newest', label: '最新添加' },
  { value: 'en_asc', label: '英文 A–Z' },
];

/** The page sizes offered; the field that took any number could not be edited (R9-033). */
export const PAGE_SIZES = [20, 50, 100, 150] as const;
export const DEFAULT_PAGE_SIZE = 100;

/** A stored page size, snapped to an offered one. */
export function pageSizeOf(value: unknown): number {
  const number = Number(value);
  return (PAGE_SIZES as readonly number[]).includes(number) ? number : DEFAULT_PAGE_SIZE;
}

/** Whether two spellings name one dictionary entry: the dictionary keys tags lower-cased and trimmed. */
export function sameTag(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** How a row with no translation is stored: the backend refuses an empty `cn`. */
export const UNTRANSLATED = '未翻译';

export function isUntranslated(cn: string | null | undefined): boolean {
  const value = (cn ?? '').trim();
  return value === '' || value === '未翻译';
}

/** A tag's translations in order — the main one, then its aliases — as the field shows them. */
export function translationsText(tag: Pick<GlossaryTag, 'cn' | 'aliases'>): string {
  if (isUntranslated(tag.cn)) return '';
  return [tag.cn, ...(tag.aliases ?? [])].join(', ');
}

/**
 * The field's text as `cn` and `aliases`: commas of either width separate, blanks drop out.
 *
 * `、` is **not** a separator (review P6-F3): the field's own helper says 用逗号分隔, the original
 * editor's batch import splits on commas alone (`cnRaw.replace(/，/g, ',').split(',')`), and a
 * Chinese name may well contain an enumeration comma — splitting on it turned one name into a name
 * and an alias.
 */
export function parseTranslations(text: string): { cn: string; aliases: string[] } {
  const parts = text
    .split(/[,，]/)
    .map((part) => part.trim())
    .filter((part) => part && part !== '未翻译');
  const unique = parts.filter((part, index) => parts.indexOf(part) === index);
  return { cn: unique[0] ?? '', aliases: unique.slice(1) };
}

type Reference = Pick<
  import('@/lib/api/admin').WikiEntry,
  'original_dub' | 'mandarin_dub' | 'fan_citation' | 'official_citation' | 'description'
>;
export type WikiPart = 'names' | 'source' | 'description' | 'all';

export function wikiSuggestions(entry: Reference) {
  const unique = (fields: string[]) => [...new Set(fields.map((s) => s.trim()).filter((s) => s && s !== '0'))];
  const names = unique([entry.original_dub, entry.mandarin_dub])
    .filter((v) => !isUntranslated(v))
    .join(', ');
  const cites = unique([entry.fan_citation, entry.official_citation].map((s) => s.replace(/[\r\n]+/g, ' ')));
  const source = cites.length ? '该标签的出处：' + cites.map((v, i) => String(i + 1) + '. ' + v).join(' ') : '';
  const description = unique([entry.description])[0] ?? '';
  return { names, source, description };
}

/** Missing reference fields never erase an existing translation, citation or description. */
export function applyWiki(form: TagForm, entry: Reference, part: WikiPart): TagForm {
  const { names, source, description } = wikiSuggestions(entry);
  const old = form.description.match(/^该标签的出处：[^\r\n]*(?:\r?\n|$)/)?.[0] ?? '';
  const body = form.description.slice(old.length);
  const nextBody = (part === 'description' || part === 'all') && description ? description : body;
  const prefix =
    (part === 'source' || part === 'all') && source
      ? source + (nextBody ? '\n' : '')
      : old + (old && !old.endsWith('\n') && nextBody ? '\n' : '');
  return {
    ...form,
    translations: (part === 'names' || part === 'all') && names ? names : form.translations,
    description: part === 'names' ? form.description : prefix + nextBody,
  };
}

export function emptyTagForm(prefill?: Partial<DerpiTagRow>): TagForm {
  return {
    en: prefill?.name ?? '',
    translations: '',
    category: prefill?.category || 'general',
    search_count: Number(prefill?.images) || 0,
    description: '',
    flags: { restricted: false },
  };
}

export function tagFormOf(tag: GlossaryTag): TagForm {
  return {
    en: tag.en,
    translations: translationsText(tag),
    category: tag.category || 'general',
    search_count: tag.search_count,
    description: tag.description,
    flags: { restricted: tag.restricted, original_translation: tag.original_translation, sensitive: tag.sensitive },
  };
}

/** The save `lib/api/picpony.ts` `saveDictionaryTag` takes: an edit names the row's id and revision. */
export interface TagSave extends TagFlags {
  id?: number;
  revision?: number;
  en: string;
  cn: string;
  aliases: string[];
  category: string;
  search_count: number;
  description: string;
}

/**
 * The save body, the row's `restricted` carried through on an edit.
 *
 * **An untouched translations field sends the stored names as they are** (review P6-F3): a stored
 * name may contain a comma, and re-parsing the comma-joined field on a save that only changed the
 * description would split it in two. Only a field the operator edited is parsed.
 */
export function tagSavePayload(form: TagForm, tag?: GlossaryTag | null): TagSave {
  const untouched = tag && form.translations === translationsText(tag);
  const { cn, aliases } = untouched ? { cn: tag.cn, aliases: [...tag.aliases] } : parseTranslations(form.translations);
  const payload: TagSave = {
    en: tag ? tag.en : form.en.trim().toLowerCase(),
    /* The backend refuses an empty `cn` (`bounded_text(.., false)`) and reads `未翻译` as "no
       translation" in every filter and count, so that is what "no translation" is written as. */
    cn: isUntranslated(cn) ? UNTRANSLATED : cn,
    aliases,
    category: form.category || 'general',
    search_count: Number(form.search_count) || 0,
    description: form.description.trim(),
    restricted: form.flags?.restricted ?? tag?.restricted ?? false,
    original_translation: form.flags?.original_translation ?? tag?.original_translation,
    sensitive: form.flags?.sensitive ?? tag?.sensitive,
  };
  if (tag) {
    payload.id = tag.id;
    payload.revision = tag.revision;
  }
  return payload;
}

/** The row as it reads after a save, for correcting the page in place before it is read again. */
export function savedTag(tag: GlossaryTag, payload: TagSave, revision?: number): GlossaryTag {
  return {
    ...tag,
    cn: payload.cn,
    aliases: payload.aliases,
    category: payload.category,
    description: payload.description,
    restricted: payload.restricted,
    original_translation: payload.original_translation ?? tag.original_translation,
    sensitive: payload.sensitive ?? tag.sensitive,
    revision: revision ?? tag.revision,
  };
}

export interface ImportTask {
  en: string;
  cn: string;
  aliases: string[];
  category: string;
  search_count: number;
  description: string;
  restricted?: boolean;
  sensitive?: boolean;
  original_translation?: boolean;
  sourceIndex?: number;
}

/**
 * `英文标签 = 主中文名, 别名1, 别名2`, one per line: a line without `=` or starting with `#` is
 * skipped, the English tag is lower-cased, a tag repeated later in the text is ignored, and a line
 * with no Chinese name is not a task.
 */

export interface JsonImportPreview {
  tasks: ImportTask[];
  skipped: number;
  invalid: number[];
}
export function parseJsonImport(text: string): JsonImportPreview {
  let raw: unknown[] = [];
  const source = text.trim();
  if (!source) return { tasks: [], skipped: 0, invalid: [] };
  try {
    const value = JSON.parse(source) as unknown;
    if (Array.isArray(value)) raw = value;
    else if (value && typeof value === 'object' && Array.isArray((value as { tags?: unknown }).tags))
      raw = (value as { tags: unknown[] }).tags;
    else if (value && typeof value === 'object' && Array.isArray((value as { entries?: unknown }).entries))
      raw = (value as { entries: unknown[] }).entries;
    else return { tasks: [], skipped: 0, invalid: [1] };
  } catch {
    const lines = source.split(/\r?\n/).filter((line) => line.trim() && !line.trimStart().startsWith('#'));
    for (let index = 0; index < lines.length; index++) {
      try {
        raw.push(JSON.parse(lines[index]!));
      } catch {
        raw.push(undefined);
      }
    }
  }
  const tasks: ImportTask[] = [];
  const invalid: number[] = [];
  let skipped = 0;
  const seen = new Set<string>();
  raw.forEach((value, index) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      invalid.push(index + 1);
      return;
    }
    const item = value as Record<string, unknown>;
    const en = typeof item.en === 'string' ? item.en.trim().toLowerCase() : '';
    const cn = typeof item.cn === 'string' ? item.cn.trim() : '';
    const aliases = item.aliases === undefined ? [] : item.aliases;
    const category = typeof item.category === 'string' && item.category.trim() ? item.category.trim() : 'general';
    const count = item.search_count === undefined ? 0 : item.search_count;
    const description = item.description === undefined ? '' : item.description;
    if (
      !en ||
      !cn ||
      en.length > 300 ||
      cn.length > 1000 ||
      !Array.isArray(aliases) ||
      aliases.length > 1000 ||
      aliases.some((v) => typeof v !== 'string' || !v.trim() || v.length > 300) ||
      typeof count !== 'number' ||
      !Number.isSafeInteger(count) ||
      count < 0 ||
      typeof description !== 'string' ||
      description.length > 100000 ||
      ['restricted', 'sensitive', 'original_translation'].some(
        (k) => item[k] !== undefined && typeof item[k] !== 'boolean',
      )
    ) {
      invalid.push(index + 1);
      return;
    }
    if (seen.has(en)) {
      skipped++;
      return;
    }
    seen.add(en);
    tasks.push({
      en,
      cn,
      aliases: aliases as string[],
      category,
      search_count: count,
      description,
      restricted: item.restricted as boolean | undefined,
      sensitive: item.sensitive as boolean | undefined,
      original_translation: item.original_translation as boolean | undefined,
      sourceIndex: index + 1,
    });
  });
  return { tasks, skipped, invalid };
}

export function parseImport(text: string): { tasks: ImportTask[]; skipped: number } {
  const tasks: ImportTask[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    // Reserved comment rows carry names which cannot round-trip through legacy separators.
    if (line.startsWith('#!picpony-v1 ')) {
      let fields: unknown;
      try {
        fields = JSON.parse(line.slice('#!picpony-v1 '.length));
      } catch {
        skipped++;
        continue;
      }
      if (
        !Array.isArray(fields) ||
        fields.length < 2 ||
        fields.length > 1002 ||
        !fields.every((v) => typeof v === 'string' && v.trim() && !v.includes('\0'))
      ) {
        skipped++;
        continue;
      }
      const en = (fields[0] as string).trim().toLowerCase(),
        cn = (fields[1] as string).trim();
      if (seen.has(en) || isUntranslated(cn)) {
        skipped++;
        continue;
      }
      seen.add(en);
      tasks.push({ en, cn, aliases: fields.slice(2), category: 'general', search_count: 0, description: '' });
      continue;
    }
    if (!line || line.startsWith('#')) continue;
    const at = line.indexOf('=');
    const en = at < 0 ? '' : line.slice(0, at).trim().toLowerCase();
    const { cn, aliases } = parseTranslations(at < 0 ? '' : line.slice(at + 1));
    if (!en || !cn || seen.has(en)) {
      skipped += 1;
      continue;
    }
    seen.add(en);
    tasks.push({ en, cn, aliases, category: 'general', search_count: 0, description: '' });
  }
  return { tasks, skipped };
}

/**
 * A page of tags in the import format, one `en = cn, alias` line each — so an export can be
 * imported again (R9-035: it wrote `A:… - B:… - C:…` joined by ` // `, which nothing reads). An
 * untranslated tag is written as a comment, since an import skips a line with no Chinese name.
 */
export function exportText(tags: readonly GlossaryTag[]): string {
  return tags
    .map((tag) => {
      const translations = translationsText(tag);
      if (!translations) return '# ' + tag.en.replace(/[\r\n]+/g, ' ') + ' =';
      const names = [tag.cn, ...(tag.aliases ?? [])];
      if (
        /^[#]|[=\r\n]/.test(tag.en.trim()) ||
        names.some((n) => /[,，\r\n]/.test(n) || n === '未翻译') ||
        new Set(names).size !== names.length
      )
        return '#!picpony-v1 ' + JSON.stringify([tag.en, ...names]);
      return tag.en + ' = ' + translations;
    })
    .join('\n');
}

/**
 * A sync of Derpibooru's popular tags, one page at a time, into new untranslated rows. The value
 * is `未翻译`, which every reader of the dictionary takes as no translation and which the backend
 * accepts as a required field.
 */
export function syncTasks(tags: readonly DerpiTagRow[]): ImportTask[] {
  return tags
    .filter((tag) => tag.name)
    .map((tag) => ({
      en: tag.name.toLowerCase(),
      cn: UNTRANSLATED,
      aliases: [],
      category: tag.category || 'general',
      search_count: Number(tag.images) || 0,
      description: '',
    }));
}

/** Pages of popular tags a sync may fetch in one run. */
export const SYNC_MAX_PAGES = 100;

export function syncRange(
  start: string,
  end: string,
): { from: number; to: number } | { error: string; field: 'start' | 'end' } {
  const from = Number(start.trim());
  const to = Number(end.trim());
  if (!/^\d+$/.test(start.trim()) || !Number.isSafeInteger(from) || from < 1)
    return { error: '起始页须为正整数', field: 'start' };
  if (!/^\d+$/.test(end.trim()) || !Number.isSafeInteger(to) || to < 1)
    return { error: '结束页须为正整数', field: 'end' };
  if (to < from) return { error: '结束页不能小于起始页', field: 'end' };
  if (to - from + 1 > SYNC_MAX_PAGES) return { error: `一次最多同步 ${SYNC_MAX_PAGES} 页`, field: 'end' };
  return { from, to };
}

/** A history row's timestamp, shown on the app's clock. */
export function historyTime(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return '';
  const date = parseBackendTime(value);
  return date ? formatDateTime(date) : value.trim();
}

/** A history row's aliases (`string[]`), joined for display. */
export function historyAliases(value: unknown): string {
  return Array.isArray(value)
    ? value.filter((alias): alias is string => typeof alias === 'string' && alias.length > 0).join('、')
    : '';
}

/** Only old clients encoded a suggestion as a separate final line. Never
 * copy an explanation into a name, including one containing a quoted marker. */
export function reportText(row: { content: string; suggestion?: string | null }) {
  const content = row.content.trim();
  if (row.suggestion != null) return { reason: content, suggestion: row.suggestion.trim() };
  const match = /(?:^|\r?\n)[ \t]*建议的正确翻译[:：][ \t]*([^\r\n]+)$/.exec(content);
  return match
    ? { reason: content.slice(0, match.index).trim(), suggestion: match[1]!.trim() }
    : { reason: content, suggestion: '' };
}

export function withSuggestion(translations: string, suggestion: string): string {
  const current = translations.trim();
  if (!suggestion || current.split(/[,，]/).some((value) => value.trim() === suggestion)) return translations;
  return current ? current + ', ' + suggestion : suggestion;
}

/** The percentage of the dictionary translated, to two places, or `null` with nothing counted. */
export function translatedShare(stats: { total: number; translated: number } | null | undefined): number | null {
  if (!stats || !(stats.total > 0)) return null;
  return Math.round((stats.translated / stats.total) * 10000) / 100;
}

/** Split a namespaced tag for suggestions only. Never change its actual lookup key. */
export function translationTerms(en: string, related: string[]) {
  const words = en
    .trim()
    .toLowerCase()
    .replace(/^(?:artist|oc)[:：]\s*/, '')
    .split(/[\s_()[\]\/-]+/u);
  return [
    ...new Set(
      [...words, ...related.map((v) => v.trim().toLowerCase())].filter((v) => v.length > 0 && v.length <= 300),
    ),
  ].slice(0, 24);
}
export function referenceNames(tag?: Record<string, unknown> | null) {
  if (!tag) return [];
  const aliases = Array.isArray(tag.aliases) ? tag.aliases : [];
  const implied = Array.isArray(tag.implied_tags) ? tag.implied_tags : [];
  return [
    ...new Set(
      [tag.aliased_tag, ...aliases, ...implied].filter((v): v is string => typeof v === 'string' && !!v.trim()),
    ),
  ].slice(0, 16);
}
export function replaceName(names: string[], index: number, promote: boolean) {
  const rest = names.filter((_, i) => i !== index);
  return (promote ? [names[index]!, ...rest] : rest).join(', ');
}

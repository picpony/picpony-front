import { getTagTranslations } from '@/lib/api/picpony';
import { bindGlossaryPolicy, notifyGlossary, type GlossaryPolicy } from '@/lib/glossaryPolicy';

/**
 * Artist and OC names are full dictionary keys. Category prefixes such as character: remain aliases for bare names.
 *
 * 与 `tagCounts` 不同，未翻译的标签（miss）也会缓存，但 TTL 短得多：
 * 计数 miss 通常是查询失败，翻译 miss 则是"词库确实没有"这一稳定状态，
 * 而词库翻译率只有约 2%——不缓存 miss 意味着每次打开详情页都要把整张图
 * 的标签重新 POST 一遍。
 */

const CACHE_KEY = 'picpony_tag_translations_v2';
const CACHE_LIMIT = 2000;
const CACHE_EVICT = 500;
/** 已翻译条目几乎不变；未翻译条目可能被社区补上，一天后重试。 */
let HIT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
let MISS_TTL_MS = 24 * 60 * 60 * 1000;

/** 单次请求上限。 */
const BATCH_SIZE = 500;

/** Names and categories share one lookup key. A tag can have a category but no translation. */
export interface TagGlossary {
  translations: Record<string, string | null>;
  categories: Record<string, string>;
  fetchedAt?: number;
}

interface CacheEntry {
  /** 中文翻译；null 表示词库未收录。 */
  c: string | null;
  /** Empty means no category. Missing on entries saved before categories were cached. */
  category?: string;
  /** 获取时间，用于上面的 TTL。 */
  t: number;
}

let cache: Map<string, CacheEntry> | null = null;
let generation = 0;
let refreshedAt = 0;
let policyRevision: number | null = null;
bindGlossaryPolicy((p: GlossaryPolicy) => {
  if (p.revision === policyRevision) return;
  const previous = policyRevision;
  policyRevision = p.revision;
  HIT_TTL_MS = p.hit_seconds * 1000;
  MISS_TTL_MS = p.miss_seconds * 1000;
  if (previous === null && p.revision === 0) return;
  generation++;
  refreshedAt = Date.now();
  cache = null;
  inFlight.clear();
  notifyGlossary();
});
const storageKey = () => (policyRevision ? CACHE_KEY + '_' + policyRevision : CACHE_KEY);

function store(): Map<string, CacheEntry> {
  if (cache) return cache;
  cache = new Map();
  if (typeof window === 'undefined') return cache;
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if ((localStorage.getItem(CACHE_KEY + '_revision') ?? CACHE_KEY) !== storageKey()) return cache;
    if (raw) {
      const now = Date.now();
      for (const [tag, entry] of Object.entries(JSON.parse(raw) as Record<string, CacheEntry>)) {
        if (!entry || (entry.c !== null && typeof entry.c !== 'string') || !Number.isFinite(entry.t)) continue;
        const ttl = entry.c !== null ? HIT_TTL_MS : MISS_TTL_MS;
        if (now >= entry.t && now - entry.t < ttl) {
          cache.set(tag, entry);
        }
      }
    }
  } catch {
    /* 缓存损坏就当冷启动。 */
  }
  return cache;
}

function persist() {
  const entries = store();
  /* 插入序即最旧在前，从头部丢弃即 FIFO。 */
  if (entries.size > CACHE_LIMIT) {
    let toDrop = entries.size - CACHE_LIMIT + CACHE_EVICT;
    for (const key of entries.keys()) {
      if (toDrop-- <= 0) break;
      entries.delete(key);
    }
  }
  try {
    localStorage.setItem(
      CACHE_KEY,
      JSON.stringify(Object.fromEntries([...entries].filter(([, entry]) => fresh(entry)))),
    );
    localStorage.setItem(CACHE_KEY + '_revision', storageKey());
  } catch {
    /* 超出配额：缓存只是优化，不是状态。 */
  }
}

/** Keep identities separate from category-only prefixes. */
export function tagTranslationKey(tag: string): string {
  if (/^(?:artist|oc)[:：]/i.test(tag)) return tag.toLowerCase();
  const colon = tag.indexOf(':');
  return (colon === -1 ? tag : tag.slice(colon + 1)).toLowerCase();
}

/** A local edit can change the spelling, category or visibility of a cached answer. */
export function clearTagGlossary() {
  generation++;
  cache = null;
  inFlight.clear();
  notifyGlossary();
  try {
    localStorage.removeItem(CACHE_KEY);
  } catch {
    /* Storage is optional. */
  }
}

function fresh(entry: CacheEntry | undefined, now = Date.now()): entry is CacheEntry {
  if (!entry) return false;
  const age = now - entry.t;
  return age >= 0 && age < (entry.c !== null ? HIT_TTL_MS : MISS_TTL_MS);
}

/**
 * 缓存里已有的翻译，同步读出（不发请求）：标签列表首次渲染就用它，已见过的标签不必先显示英文
 * 再换成中文。只返回仍在有效期内的条目；缺席的标签不出现在结果里。服务端没有缓存，返回空对象。
 */
export function peekTagGlossary(tags: readonly string[]): TagGlossary {
  const translations: TagGlossary['translations'] = {};
  const categories: TagGlossary['categories'] = {};
  if (typeof window === 'undefined' || !tags.length) return { translations, categories };
  const entries = store();
  const now = Date.now();
  for (const tag of tags) {
    const key = tagTranslationKey(tag);
    const hit = entries.get(key);
    if (!fresh(hit, now)) continue;
    translations[key] = hit.c;
    if (typeof hit.category === 'string' && hit.category) categories[key] = hit.category;
  }
  return { translations, categories };
}

export function peekTagTranslations(tags: readonly string[]): Record<string, string | null> {
  return peekTagGlossary(tags).translations;
}

/**
 * 把别处读到的翻译（服务端随详情首屏带来的那份）记进缓存，下次打开同一批标签时直接命中。
 * 只写入字符串译名与"词库未收录"的确定答案；不同的新结果覆盖旧缓存。
 */
export function rememberTagGlossary({ translations, categories, fetchedAt }: TagGlossary) {
  if (typeof window === 'undefined') return;
  const entries = store();
  const now = Date.now();
  let changed = false;
  for (const [key, value] of Object.entries(translations)) {
    const hit = entries.get(key);
    if (fetchedAt !== undefined && ((hit && hit.t > fetchedAt) || fetchedAt < refreshedAt)) continue;
    const valid = fresh(hit, now);
    if (valid && hit.c === value && hit.category === (categories[key] ?? '')) continue;
    // A newly obtained answer replaces the old name and category together.
    const category = typeof categories[key] === 'string' ? categories[key] : '';
    entries.set(key, { c: value, category, t: now });
    changed = true;
  }
  if (changed) {
    persist();
    notifyGlossary();
  }
}

// Keep the rows themselves until every reader has received them. FIFO eviction can happen
// inside persist(), before even the first reader's promise callback runs.
type Batch = Map<string, CacheEntry | undefined>;
const inFlight = new Map<string, Promise<Batch>>();

async function readBatch(keys: string[]): Promise<Batch> {
  const started = generation;
  const entries = store();
  const prior = new Map(keys.map((key) => [key, entries.get(key)]));
  const rows: Batch = new Map();
  // A failed category upgrade must not erase a fresh legacy name or cache a transient miss.
  for (const key of keys) {
    const hit = entries.get(key);
    rows.set(key, fresh(hit) ? hit : undefined);
  }
  const data = await getTagTranslations(keys).catch(() => null);
  if (started !== generation) return new Map();
  if (!data?.translations || typeof data.translations !== 'object' || Array.isArray(data.translations)) return rows;

  const now = Date.now();
  for (const key of keys) {
    if (entries.get(key) !== prior.get(key)) {
      rows.set(key, entries.get(key));
      continue;
    }
    const name = data.translations[key];
    const category = data.categories?.[key];
    const entry = {
      c: typeof name === 'string' ? name : null,
      category: typeof category === 'string' ? category : '',
      t: now,
    };
    rows.set(key, entry);
    entries.set(key, entry);
  }
  persist();
  return rows;
}

/**
 * Translations use tagTranslationKey; a known miss maps to null.
 * （与 `tagCounts` 的 null 语义一致：null 也是"已查询过"的结果，调用方据此
 * 停止追问）。`onPartial` 会在每组结果到达时被调用（缓存命中在下一微任务、
 * 请求逐批），让画面先拿到手头已有的翻译。
 */
export async function loadTagTranslations(
  tags: string[],
  onPartial?: (translations: Record<string, string | null>, categories: Record<string, string>) => void,
): Promise<Record<string, string | null>> {
  const entries = store();
  const cached: Batch = new Map();
  const groups = new Map<Promise<Batch>, string[]>();
  const missing: string[] = [];

  for (const key of new Set(tags.map(tagTranslationKey))) {
    const hit = entries.get(key);
    if (fresh(hit) && typeof hit.category === 'string') {
      cached.set(key, hit);
      continue;
    }
    const request = inFlight.get(key);
    if (!request) {
      missing.push(key);
      continue;
    }
    // A concurrent caller may want only a subset of an earlier batch.
    const keys = groups.get(request);
    if (keys) keys.push(key);
    else groups.set(request, [key]);
  }

  if (cached.size) groups.set(Promise.resolve(cached), [...cached.keys()]);
  for (let i = 0; i < missing.length; i += BATCH_SIZE) {
    const keys = missing.slice(i, i + BATCH_SIZE);
    const request = readBatch(keys);
    groups.set(request, keys);
    for (const key of keys) inFlight.set(key, request);
    void request.then(() => {
      for (const key of keys) if (inFlight.get(key) === request) inFlight.delete(key);
    });
  }

  const started = generation;
  const result: Record<string, string | null> = Object.create(null);
  await Promise.all(
    Array.from(groups, async ([request, keys]) => {
      const rows = await request;
      if (started !== generation) return;
      const translations: TagGlossary['translations'] = Object.create(null);
      const categories: TagGlossary['categories'] = Object.create(null);
      for (const key of keys) {
        const entry = entries.get(key) ?? rows.get(key);
        if (!entry) continue;
        translations[key] = entry.c;
        if (typeof entry?.category === 'string' && entry.category) categories[key] = entry.category;
      }
      Object.assign(result, translations);
      onPartial?.(translations, categories);
    }),
  );
  return result;
}

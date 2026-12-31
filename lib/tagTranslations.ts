import { getTagTranslations } from '@/lib/api/picpony';
import { LS_KEYS } from '@/lib/constants';
import {
  DEFAULT_GLOSSARY_POLICY,
  recordGlossaryCheck,
  validGlossaryPolicy,
  watchGlossaryPolicy,
  type GlossaryPolicy,
} from '@/lib/glossaryPolicy';

/**
 * Artist and OC names are full dictionary keys. Category prefixes such as character: remain aliases for bare names.
 *
 * 与 `tagCounts` 不同，未翻译的标签（miss）也会缓存，但 TTL 短得多：
 * 计数 miss 通常是查询失败，翻译 miss 则是"词库确实没有"这一稳定状态，
 * 而词库翻译率只有约 2%——不缓存 miss 意味着每次打开详情页都要把整张图
 * 的标签重新 POST 一遍。
 */

const CACHE_KEY = LS_KEYS.tagTranslations;
const CACHE_LIMIT = 2000;
const CACHE_EVICT = 500;

/** 单次请求上限。 */
const BATCH_SIZE = 500;

/** Names and categories share one lookup key. A tag can have a category but no translation. */
export interface TagGlossary {
  translations: Record<string, string | null>;
  categories: Record<string, string>;
  fetchedAt?: number;
  cache_policy?: GlossaryPolicy;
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
let policy = DEFAULT_GLOSSARY_POLICY;
let refreshedAt = 0;
let stamp: string | null = null;
const listeners = new Set<() => void>();
const refreshResources = new Set<() => void>();
let stopWatching: (() => void) | undefined;

export const glossaryEpoch = () => generation;

export function subscribeGlossary(listener: () => void) {
  listeners.add(listener);
  stopWatching ??= watchGlossaryPolicy(adoptGlossaryPolicy, store().size > 0);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      stopWatching?.();
      stopWatching = undefined;
    }
  };
}

/** Only invalidations change the stamp. A suspended tab cannot relabel old rows with a new revision. */
function store(): Map<string, CacheEntry> {
  if (cache) return cache;
  cache = new Map();
  if (typeof window === 'undefined') return cache;
  try {
    stamp = localStorage.getItem(LS_KEYS.tagGlossaryChanged);
    if (stamp) {
      const saved = JSON.parse(stamp);
      if (validGlossaryPolicy(saved?.policy) && saved.policy.revision >= policy.revision) policy = saved.policy;
      // Older tabs announce dictionary edits with just a timestamp.
      const time = saved?.refreshedAt ?? saved;
      if (Number.isFinite(time)) refreshedAt = Math.max(refreshedAt, Math.min(time, Date.now()));
    }
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return cache;
    const saved = JSON.parse(raw);
    if (saved.stamp !== stamp) return cache;
    const now = Date.now();
    for (const [tag, entry] of Object.entries(saved.entries as Record<string, CacheEntry>)) {
      if (entry && (entry.c === null || typeof entry.c === 'string') && Number.isFinite(entry.t) && fresh(entry, now)) {
        cache.set(tag, entry);
      }
    }
  } catch {
    /* A damaged or unavailable cache is a cold start. */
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
    if (localStorage.getItem(LS_KEYS.tagGlossaryChanged) !== stamp) return;
    const now = Date.now();
    const rows = Object.fromEntries([...entries].filter(([, entry]) => fresh(entry, now)));
    localStorage.setItem(CACHE_KEY, JSON.stringify({ stamp, entries: rows }));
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

function notifyGlossary() {
  generation++;
  for (const listener of listeners) listener();
}

function receiveInvalidation() {
  cache = null;
  inFlight.clear();
  for (const refresh of refreshResources) refresh();
  notifyGlossary();
}

/** A network response can win the race with another tab’s queued storage event. */
function stampChanged() {
  try {
    return cache !== null && localStorage.getItem(LS_KEYS.tagGlossaryChanged) !== stamp;
  } catch {
    return false;
  }
}

function publishStamp() {
  stamp = JSON.stringify({ policy, refreshedAt });
  try {
    localStorage.removeItem(CACHE_KEY);
    localStorage.setItem(LS_KEYS.tagGlossaryChanged, stamp);
  } catch {
    /* Storage is optional. */
  }
}

export function adoptGlossaryPolicy(next: GlossaryPolicy) {
  if (!validGlossaryPolicy(next)) throw new Error('Invalid glossary cache policy');
  if (stampChanged()) receiveInvalidation();
  store();
  if (next.revision <= policy.revision) return;
  policy = next;
  clearTagGlossary();
  for (const refresh of refreshResources) refresh();
}

/** A cold batch and its policy are one snapshot. No prior answers or pending UI need replacing. */
function acceptSnapshot(next: GlossaryPolicy | undefined, fetchedAt?: number) {
  if (stampChanged()) {
    receiveInvalidation();
    return false;
  }
  if (!next) return true; // Rolling upgrade from a backend without batch metadata.
  if (!validGlossaryPolicy(next) || next.revision < policy.revision) return false;
  recordGlossaryCheck(fetchedAt);
  if (next.revision === policy.revision) return true;
  if (generation === 0 && !cache?.size) {
    policy = next;
    publishStamp();
    return true;
  }
  adoptGlossaryPolicy(next);
  return false;
}

/** A local edit can change the spelling, category or visibility of a cached answer. */
export function clearTagGlossary() {
  if (stampChanged()) cache = null;
  store();
  cache = new Map();
  inFlight.clear();
  refreshedAt = Date.now();
  publishStamp();
  notifyGlossary();
}

/** Exact entries and batch translations have different alias rules. Recheck a contradicted miss, never copy the display label. */
export function recheckGlossaryMiss(tag: string) {
  const key = tagTranslationKey(tag);
  if (key !== tag.toLowerCase()) return;
  const entries = store();
  if (entries.get(key)?.c !== null) return;
  entries.delete(key);
  persist();
  notifyGlossary();
}

/** Resource invalidation belongs to the shell; only mounted readers need the poller. */
export function bindTagGlossaryRefresh(refresh: () => void) {
  refreshResources.add(refresh);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== LS_KEYS.tagGlossaryChanged) return;
    if (event.key !== null && event.newValue === stamp) return;
    receiveInvalidation();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    refreshResources.delete(refresh);
    window.removeEventListener('storage', onStorage);
  };
}

function fresh(entry: CacheEntry | undefined, now = Date.now()): entry is CacheEntry {
  if (!entry) return false;
  const age = now - entry.t;
  return age >= 0 && age < (entry.c !== null ? policy.hit_seconds : policy.miss_seconds) * 1000;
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
export function rememberTagGlossary({ translations, categories, fetchedAt, cache_policy }: TagGlossary) {
  if (typeof window === 'undefined') return;
  const entries = store();
  const now = Date.now();
  const acquired = Math.min(fetchedAt ?? now, now);
  if (fetchedAt !== undefined && acquired <= refreshedAt) return;
  if (!acceptSnapshot(cache_policy, acquired)) return;
  let changed = false;
  for (const [key, value] of Object.entries(translations)) {
    const hit = entries.get(key);
    if (hit && hit.t > acquired) continue;
    const valid = fresh(hit, now);
    // A memoised direct page can predate a newly translated tag. Confirm cold misses in the browser.
    if (fetchedAt !== undefined && value === null && !valid) continue;
    if (valid && hit.c === value && hit.category === (categories[key] ?? '')) continue;
    // A newly obtained answer replaces the old name and category together.
    const category = typeof categories[key] === 'string' ? categories[key] : '';
    const entry = { c: value, category, t: acquired };
    if (!fresh(entry, now)) {
      if (entries.delete(key)) changed = true;
      continue;
    }
    entries.set(key, entry);
    changed = true;
  }
  if (changed) persist();
}

// Keep the rows themselves until every reader has received them. FIFO eviction can happen
// inside persist(), before even the first reader's promise callback runs.
type Batch = Map<string, CacheEntry | undefined>;
const inFlight = new Map<string, Promise<Batch>>();

async function readBatch(keys: string[]): Promise<Batch> {
  const entries = store();
  const prior = new Map(keys.map((key) => [key, entries.get(key)]));
  const rows: Batch = new Map();
  // A failed category upgrade must not erase a fresh legacy name or cache a transient miss.
  for (const key of keys) {
    const hit = entries.get(key);
    rows.set(key, fresh(hit) ? hit : undefined);
  }
  const data = await getTagTranslations(keys).catch(() => null);
  if (cache !== entries) return new Map();
  if (!data?.translations || typeof data.translations !== 'object' || Array.isArray(data.translations)) return rows;
  if (!acceptSnapshot(data.cache_policy)) return new Map();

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
    if (fresh(entry, now)) entries.set(key, entry);
    else entries.delete(key);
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

  const result: Record<string, string | null> = Object.create(null);
  await Promise.all(
    Array.from(groups, async ([request, keys]) => {
      const rows = await request;
      if (cache !== entries) return;
      const translations: TagGlossary['translations'] = Object.create(null);
      const categories: TagGlossary['categories'] = Object.create(null);
      for (const key of keys) {
        const current = entries.get(key);
        const entry = fresh(current) ? current : rows.get(key);
        if (!entry) continue;
        translations[key] = entry.c;
        if (entry.category) categories[key] = entry.category;
      }
      Object.assign(result, translations);
      onPartial?.(translations, categories);
    }),
  );
  return cache === entries ? result : Object.create(null);
}

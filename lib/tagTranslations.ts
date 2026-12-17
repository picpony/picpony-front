import { getTagTranslations } from '@/lib/api/picpony';

/**
 * 词库中文翻译的批量加载与缓存。词库的 en 存的是不带命名空间前缀的纯标签名
 * （接口验证：`character:trixie` 查不到、`trixie` 查得到），所以查询与缓存
 * 的 key 统一剥离 `xxx:` 前缀并转小写。
 *
 * 与 `tagCounts` 不同，未翻译的标签（miss）也会缓存，但 TTL 短得多：
 * 计数 miss 通常是查询失败，翻译 miss 则是"词库确实没有"这一稳定状态，
 * 而词库翻译率只有约 2%——不缓存 miss 意味着每次打开详情页都要把整张图
 * 的标签重新 POST 一遍。
 */

const CACHE_KEY = 'picpony_tag_translations_v1';
const CACHE_LIMIT = 2000;
const CACHE_EVICT = 500;
/** 已翻译条目几乎不变；未翻译条目可能被社区补上，一天后重试。 */
const HIT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 24 * 60 * 60 * 1000;

/** 单次请求上限。 */
const BATCH_SIZE = 500;

/** Names and categories share one lookup key. A tag can have a category but no translation. */
export interface TagGlossary {
  translations: Record<string, string | null>;
  categories: Record<string, string>;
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

function store(): Map<string, CacheEntry> {
  if (cache) return cache;
  cache = new Map();
  if (typeof window === 'undefined') return cache;
  try {
    const raw = localStorage.getItem(CACHE_KEY);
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
    localStorage.setItem(CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    /* 超出配额：缓存只是优化，不是状态。 */
  }
}

/** 剥离命名空间前缀：`artist:xxx` → `xxx` */
export function tagTranslationKey(tag: string): string {
  const colon = tag.indexOf(':');
  return (colon === -1 ? tag : tag.slice(colon + 1)).toLowerCase();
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
 * 只写入字符串译名与"词库未收录"的确定答案；已有且仍新鲜的条目不覆盖。
 */
export function rememberTagGlossary({ translations, categories }: TagGlossary) {
  if (typeof window === 'undefined') return;
  const entries = store();
  const now = Date.now();
  let changed = false;
  for (const [key, value] of Object.entries(translations)) {
    const hit = entries.get(key);
    const category = typeof categories[key] === 'string' ? categories[key] : '';
    if (fresh(hit, now)) {
      // Fill in the missing field of a pre-category cache entry without extending its TTL.
      if (hit.category !== undefined) continue;
      hit.category = category;
    } else {
      entries.set(key, { c: value, category, t: now });
    }
    changed = true;
  }
  if (changed) persist();
}

/** 请求在途的翻译，使并发调用合并到同一次请求。 */
const inFlight = new Map<string, Promise<string | null>>();

/**
 * 各标签的中文翻译，key 为剥离前缀后的小写名；词库未收录的标签对应 null
 * （与 `tagCounts` 的 null 语义一致：null 也是"已查询过"的结果，调用方据此
 * 停止追问）。`onPartial` 会在每组结果到达时被调用（缓存命中在下一微任务、
 * 请求逐批），让画面先拿到手头已有的翻译。
 */
export async function loadTagTranslations(
  tags: string[],
  onPartial?: (translations: Record<string, string | null>, categories: Record<string, string>) => void,
): Promise<Record<string, string | null>> {
  const entries = store();
  const cached: Record<string, string | null> = Object.create(null);
  const joined: { tag: string; translation: Promise<string | null> }[] = [];
  const missing: string[] = [];
  const claimed = new Set<string>();

  for (const tag of tags) {
    const key = tagTranslationKey(tag);
    const hit = entries.get(key);
    if (fresh(hit) && typeof hit.category === 'string') {
      cached[key] = hit.c;
      continue;
    }
    const existing = inFlight.get(key);
    if (existing) {
      joined.push({ tag: key, translation: existing });
      continue;
    }
    if (claimed.has(key)) continue;
    claimed.add(key);
    missing.push(key);
  }

  const groups: Promise<Record<string, string | null>>[] = [];

  if (Object.keys(cached).length > 0) groups.push(Promise.resolve(cached));

  if (joined.length > 0) {
    groups.push(
      Promise.all(joined.map(({ tag, translation }) => translation.then((t) => [tag, t] as const))).then((pairs) =>
        Object.fromEntries(pairs),
      ),
    );
  }

  for (let i = 0; i < missing.length; i += BATCH_SIZE) {
    const batch = missing.slice(i, i + BATCH_SIZE);
    const misses = () => Object.fromEntries(batch.map((tag) => [tag, null]));
    const request: Promise<Record<string, string | null>> = getTagTranslations(batch)
      .then((data) => {
        // A failed read is settled for this view, but must not persist as a
        // dictionary miss. A later visit can retry a transient outage.
        if (!data?.translations) return misses();
        const translations = Object.fromEntries(
          batch.map((tag) => [tag, typeof data.translations[tag] === 'string' ? data.translations[tag] : null]),
        );
        const now = Date.now();
        for (const tag of batch) {
          const category = data.categories?.[tag];
          entries.set(tag, { c: translations[tag], category: typeof category === 'string' ? category : '', t: now });
        }
        persist();
        return translations;
      })
      .catch(misses);

    for (const tag of batch) {
      const settled = request.then(
        (translations) => translations[tag] ?? null,
        () => null,
      );
      inFlight.set(tag, settled);
      void settled.then(() => {
        if (inFlight.get(tag) === settled) inFlight.delete(tag);
      });
    }

    groups.push(request);
  }

  const result: Record<string, string | null> = Object.create(null);
  const parts = await Promise.all(
    groups.map((group) =>
      group.then((part) => {
        if (onPartial) {
          // Cache hits, shared in-flight reads and new batches all publish the same category data.
          const categories: Record<string, string> = Object.create(null);
          for (const key of Object.keys(part)) {
            const entry = entries.get(key);
            if (fresh(entry) && typeof entry.category === 'string' && entry.category) categories[key] = entry.category;
          }
          onPartial(part, categories);
        }
        return part;
      }),
    ),
  );
  for (const part of parts) {
    for (const [tag, cn] of Object.entries(part)) {
      result[tag] = cn ?? null;
    }
  }
  /* 每个请求过的拼写都有条目（含 null），与 tagCounts 保持一致。 */
  for (const tag of tags) {
    const key = tagTranslationKey(tag);
    if (!(key in result)) result[key] = entries.get(key)?.c ?? null;
  }
  return result;
}

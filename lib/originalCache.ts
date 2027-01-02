import type { SplitProof } from '@/lib/mediaParts';
import { directMediaUrl, originalMaxAge } from '@/lib/mediaRoute';

const STORE = 'picpony-originals-v1';
const MEMORY_BYTES = 64 * 1024 * 1024;
const DISK_BYTES = 256 * 1024 * 1024;
const MEMORY_MS = 5 * 60_000;
const DISK_MS = 7 * 24 * 60 * 60_000;
const memory = new Map<string, { blob: Blob; expires: number; timer: number }>();
let epoch = 0;

function forget(key: string) {
  const entry = memory.get(key);
  if (!entry) return;
  clearTimeout(entry.timer);
  memory.delete(key);
}

function clearMemory() {
  epoch++;
  for (const key of memory.keys()) forget(key);
}

function storage() {
  if (typeof window === 'undefined') return;
  try {
    return window.caches;
  } catch {
    // Storage can be disabled even in a secure context.
    return undefined;
  }
}

/** Called by the shell on session changes, even if the viewer has never mounted. */
export function clearOriginalCache() {
  clearMemory();
  void storage()
    ?.delete(STORE)
    .catch(() => {});
}

if (typeof window !== 'undefined') window.addEventListener('pagehide', clearMemory);

function remember(key: string, blob: Blob, until: number) {
  forget(key);
  let used = blob.size;
  for (const entry of memory.values()) used += entry.blob.size;
  for (const [oldest, entry] of memory) {
    if (used <= MEMORY_BYTES) break;
    used -= entry.blob.size;
    forget(oldest);
  }
  const expires = Math.min(Date.now() + MEMORY_MS, until);
  const timer = window.setTimeout(() => forget(key), expires - Date.now());
  memory.set(key, { blob, timer, expires });
}

// Calculate freshness at header receipt, not when the first body chunk arrives.
function expiresAt(headers: Headers, receivedAt: number) {
  const maxAge = originalMaxAge(headers.get('cache-control') ?? '');
  const date = Date.parse(headers.get('date') ?? '');
  const age = Number(headers.get('age') ?? 0);
  if (!Number.isSafeInteger(age) || age < 0) return 0;
  const origin = Number.isFinite(date) ? date : receivedAt;
  const expires = headers.get('expires');
  if (maxAge === undefined && expires === null) return undefined;
  const lifetime = maxAge === undefined ? Date.parse(expires ?? '') - origin : maxAge * 1000;
  if (!Number.isFinite(lifetime) || lifetime <= 0) return 0;
  const generatedAt = Math.min(origin, receivedAt - age * 1000);
  return Math.min(receivedAt + DISK_MS, generatedAt + lifetime);
}

async function persist(store: CacheStorage, key: string, blob: Blob, expires: number, generation: number) {
  const cache = await store.open(STORE);
  if (epoch !== generation || expires <= Date.now()) return;
  // Store a fresh 200, never the network 206, its headers or a blob: URL.
  await cache.put(key, new Response(blob, { headers: { 'X-Expires': String(expires) } }));
  // Count bytes from keys, not response bodies. Keep the newest files first.
  let used = 0;
  for (const request of [...(await cache.keys())].reverse()) {
    used += Number(new URL(request.url).searchParams.get('size'));
    if (used > DISK_BYTES) await cache.delete(request);
  }
}

type Verify = (bytes: Uint8Array<ArrayBuffer>, type: string) => Promise<boolean> | boolean;

// Cache Storage is optional. A cancelled or timed-out read must never publish or
// delete an entry after a newer transfer has replaced it.
async function restore(store: CacheStorage, key: string, size: number, verify: Verify, current: () => boolean) {
  let timer: number | undefined;
  const active = () => timer !== undefined && current();
  async function lookup() {
    const response = await store.match(key, { cacheName: STORE });
    if (!response || !active()) return;
    const expires = Number(response.headers.get('X-Expires'));
    const now = Date.now();
    const blob = response.status === 200 && expires > now && expires <= now + DISK_MS ? await response.blob() : null;
    if (blob?.size === size && active()) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (!active()) return;
      const valid = await verify(bytes, blob.type);
      if (!active()) return;
      if (valid && expires > Date.now()) {
        remember(key, blob, expires);
        // ZIP needs these exact bytes. Do not unpack the same Blob twice or memoize both.
        return { blob, bytes };
      }
    }
    if (!active()) return;
    const cache = await store.open(STORE);
    if (active()) await cache.delete(key);
  }
  try {
    const timeout = new Promise<undefined>((resolve) => {
      timer = window.setTimeout(resolve, 1000);
    });
    return await Promise.race([lookup(), timeout]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
    timer = undefined;
  }
}

/** One confirmed open, Save or ZIP entry. Identity follows the public file, not its route. */
export function originalCache(raw: string, proof: SplitProof) {
  const key = `${directMediaUrl(raw)}?size=${proof.size}&sha512=${proof.sha512_hash.toLowerCase()}`;
  const generation = epoch;
  const store = storage();
  let expires = Infinity;
  let explicit = true;
  return {
    read(signal: AbortSignal | undefined, verify: Verify) {
      const hit = memory.get(key);
      if (hit && hit.expires > Date.now()) {
        memory.delete(key);
        memory.set(key, hit);
        return { blob: hit.blob, bytes: undefined };
      }
      if (!store) return;
      return restore(store, key, proof.size, verify, () => generation === epoch && !signal?.aborted);
    },
    observe(headers: Headers, receivedAt: number, whole: boolean) {
      // A whole response supersedes every discarded range, including its policy.
      if (whole) {
        expires = Infinity;
        explicit = true;
      }
      const until = expiresAt(headers, receivedAt);
      if (until === undefined) explicit = false;
      else expires = Math.min(expires, until);
    },
    write(blob: Blob) {
      // A shortened direct PNG may have passed structural checks with a stale hash.
      if (typeof window === 'undefined' || epoch !== generation || blob.size !== proof.size || expires <= Date.now())
        return;
      remember(key, blob, expires);
      if (store && explicit && Number.isFinite(expires)) {
        void persist(store, key, blob, expires, generation).catch(() => {});
      }
    },
  };
}

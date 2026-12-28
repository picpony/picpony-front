/** The browser/server workload is versioned and fixed here, never supplied by a response. */
export const WORK_ALGORITHM = 'sha256-12-v1';
const BATCH_SIZE = 32;
const NONCE_LIMIT = 65_536;
const WORK_BUDGET_MS = 1_200;

/** No worker bundle or synchronous crypto. Yield to input between small native batches. */
export async function browserWork(salt: string, signal: AbortSignal): Promise<number> {
  const deadline = performance.now() + WORK_BUDGET_MS;
  const encoder = new TextEncoder();
  for (let start = 0; start < NONCE_LIMIT && performance.now() < deadline; start += BATCH_SIZE) {
    signal.throwIfAborted();
    const batch = Array.from({ length: BATCH_SIZE }, (_, offset) =>
      crypto.subtle.digest('SHA-256', encoder.encode(`${salt}:${start + offset}`)),
    );
    const hashes = await Promise.all(batch);
    signal.throwIfAborted();
    if (performance.now() >= deadline) break;
    const match = hashes.findIndex((hash) => {
      const bytes = new Uint8Array(hash);
      return bytes[0] === 0 && bytes[1] < 16;
    });
    if (match !== -1) return start + match;
  }
  throw new Error('自动验证超时，请使用滑块');
}
